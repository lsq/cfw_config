import path from 'node:path';
import { loadConfig } from '../config/load';
import type { Config } from '../config/schema';
import { readNodpMeta, type NodpMeta } from '../dedupe/meta';
import { sanitizeFileName } from '../downloader/filename';
import { validateSourceId, DEFAULT_SOURCE_ID } from '../sources';
import { resolveMihomoBinary } from '../tester/mihomo-binary';
import type { MihomoDeps } from '../tester/mihomo';
import { testWithTcp } from '../tester/tcp';
import type { TestResult } from '../tester/types';
import type { ClashProxy } from '../types';
import { logger } from '../utils/logger';
import {
  canaryVerdict,
  loadDriftState,
  nextDriftState,
  pickCanaries,
  saveDriftState,
} from './guard';
import { dedupeByFingerprint, readNodpDir } from './reader';
import { exportAvailable } from './output';
import { writeTestedSnapshot } from './output/tested';
import { fingerprint } from './fingerprint';
import { ewma } from './scoring/score';
import { nextInterval, selectDue, successRate } from './scheduler';
import { isUdpType, l0Filter, l1Filter, l2Test } from './stages';
import type { ConnectFn } from './stages';
import type { L2TestDeps } from './stages/l2';
import {
  acquireStoreLock,
  JsonNodeStore,
  loadMeta,
  saveMeta,
  type StoreLock,
} from './store';
import type {
  IncrementalSummary,
  L1Item,
  L1Outcome,
  L2Item,
  L2Outcome,
  NodeState,
} from './types';

export interface IncrementalDeps {
  mihomo?: MihomoDeps;
  connect?: ConnectFn;
  l2Test?: L2TestDeps['test'];
  tcpTest?: (
    proxies: readonly ClashProxy[],
    options: { timeout: number; concurrency: number; signal?: AbortSignal }
  ) => Promise<TestResult[]>;
  resolveMihomo?: (test: Config['test']) => { binary: string } | null;
  random?: () => number;
}

export interface IncrementalRunOptions {
  /** config.yaml 路径；与 configObject 二选一 */
  config?: string;
  /** 已解析并完成来源覆盖的配置；提供时不再读取 config.yaml */
  configObject?: Config;
  source?: string;
  inputDir?: string;
  storeDir?: string;
  outputDir?: string;
  limit?: number;
  full?: boolean;
  force?: boolean;
  sampleRatio?: number;
  lock?: boolean;
  now?: number;
  epoch?: number;
  /** 是否把结果写成 outputs/{source}/tested 兼容快照 */
  writeTested?: boolean;
  /** 覆盖 tested 目录 */
  testedDir?: string;
  signal?: AbortSignal;
  deps?: IncrementalDeps;
}

interface PendingFailure {
  fp: string;
  stage: 'l1' | 'l2';
  error: string;
}

function uniqueStates(states: readonly NodeState[]): NodeState[] {
  const seen = new Set<string>();
  const out: NodeState[] = [];
  for (const state of states) {
    if (seen.has(state.fp)) continue;
    seen.add(state.fp);
    out.push(state);
  }
  return out;
}

/**
 * 当前 L0 只做静态过滤，被拒绝的节点会长期保留 `lastStage = l0`。
 * 这些状态不是旧 DNS/L1 预筛残留，不应反复提示用户 `--force`。
 */
function isStaticL0Reason(reason: string | undefined): boolean {
  if (!reason) return false;
  return /^(不支持的 type:|server 为空|端口非法:|缺少必填字段:|内网\/保留地址:)/.test(
    reason
  );
}

/** 统计旧 DNS-L0 / L1 预筛残留；当前静态 L0 拒绝不计入。 */
export function countLegacyPrecheck(states: readonly NodeState[]): number {
  return states.filter(
    (state) =>
      state.lastStage === 'l1' ||
      (state.lastStage === 'l0' && !isStaticL0Reason(state.lastError))
  ).length;
}

function resultToOutcome(fp: string, result: TestResult): L2Outcome {
  return {
    fp,
    ok: result.ok,
    ...(result.latency !== undefined ? { latency: result.latency } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.skipped !== undefined ? { skipped: result.skipped } : {}),
  };
}

function toMihomoDns(
  dns: Config['incremental']['l2']['dns']
): Record<string, unknown> | undefined {
  if (!dns) return undefined;
  const out: Record<string, unknown> = { enable: dns.enable };
  if (dns.ipv6 !== undefined) out.ipv6 = dns.ipv6;
  if (dns['use-hosts'] !== undefined) out['use-hosts'] = dns['use-hosts'];
  for (const key of [
    'default-nameserver',
    'nameserver',
    'proxy-server-nameserver',
    'direct-nameserver',
  ] as const) {
    const value = dns[key];
    if (value && value.length > 0) out[key] = value;
  }
  return out;
}

export async function runIncremental(
  options: IncrementalRunOptions
): Promise<IncrementalSummary> {
  const started = performance.now();
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!options.configObject && !options.config) {
    throw new Error('runIncremental 需要 config 或 configObject');
  }
  const config =
    options.configObject ?? (await loadConfig(options.config as string));
  const source = validateSourceId(options.source ?? DEFAULT_SOURCE_ID);
  const sourceOutput = path.resolve(
    options.configObject
      ? config.outputDir
      : path.join(config.outputDir, source)
  );
  const inputDir =
    options.inputDir !== undefined
      ? path.resolve(options.inputDir)
      : (config.incremental.inputDir ?? path.join(sourceOutput, 'nodp'));
  const storeDir =
    options.storeDir !== undefined
      ? path.resolve(options.storeDir)
      : (config.incremental.storeDir ?? path.join(sourceOutput, 'incremental'));
  const outputDir =
    options.outputDir !== undefined
      ? path.resolve(options.outputDir)
      : (config.incremental.outputDir ?? path.join(storeDir, 'available'));
  const deps = options.deps ?? {};
  const random = deps.random ?? Math.random;

  let lock: StoreLock | undefined;
  if (options.lock !== false) {
    lock = await acquireStoreLock(storeDir);
  }
  try {
    const read = await readNodpDir(inputDir);
    if (read.files === 0) {
      throw new Error(
        `没有找到 *_nodp.yaml：${inputDir}。请先运行 dedupe，或用 --dir 指定目录。`
      );
    }
    const nodpMeta: NodpMeta = await readNodpMeta(inputDir).catch(() => ({}));
    const modeByProvider = new Map(
      config.providers.map((provider) => [provider.name, provider.mode])
    );
    const modeByFile = new Map(
      config.providers.map((provider) => [
        sanitizeFileName(provider.name),
        provider.mode,
      ])
    );
    const bypassFps = new Set<string>();
    const ignoredFps = new Set<string>();
    for (const entry of read.entries) {
      for (const proxy of entry.proxies) {
        const provider = nodpMeta[entry.key]?.[proxy.name];
        const mode =
          (provider !== undefined ? modeByProvider.get(provider) : undefined) ??
          modeByFile.get(entry.key) ??
          'normal';
        if (mode === 'skipTest') bypassFps.add(fingerprint(proxy));
        else if (mode === 'unused') ignoredFps.add(fingerprint(proxy));
      }
    }

    const deduped = dedupeByFingerprint(
      read.proxies.filter((proxy) => !ignoredFps.has(fingerprint(proxy)))
    );
    const limited =
      options.limit !== undefined && options.limit > 0
        ? deduped.items.slice(0, options.limit)
        : deduped.items;
    const testable = limited.filter((item) => !bypassFps.has(item.fp));
    const bypass = limited.filter((item) => bypassFps.has(item.fp));
    const processFps = new Set(testable.map((item) => item.fp));

    const store = new JsonNodeStore(storeDir);
    await store.load();
    store.upsertMany(
      limited.map((item) => ({ fp: item.fp, raw: item.proxy })),
      now
    );

    const meta = await loadMeta(storeDir);
    const fullHours = config.incremental.scheduler.fullRunEveryHours;
    const autoFull = now - meta.lastFullAt >= fullHours * 3600;
    const full = Boolean(options.full || options.force || autoFull);
    if (full) await saveMeta(storeDir, { lastFullAt: now });

    const states = [...store.all()];
    const legacyPrecheck = countLegacyPrecheck(states);
    if (!full && legacyPrecheck > 0) {
      logger.warn(
        `[incremental] 检测到 ${legacyPrecheck} 个旧 L0/L1 预筛状态（非当前静态过滤）；` +
          '首次切换到无 DNS/advisory 方案后请执行一次 --force'
      );
    }
    const drift = await loadDriftState(storeDir);
    const baseRatio =
      options.sampleRatio ?? config.incremental.scheduler.sampleRatio;
    const sampleRatio =
      options.sampleRatio !== undefined
        ? options.sampleRatio
        : drift?.escalated === true
          ? Math.max(baseRatio, drift.ratio)
          : baseRatio;
    const selection = selectDue(states, {
      now,
      sampleRatio,
      full,
      random,
    });
    const due = selection.due.filter((state) => processFps.has(state.fp));
    const sampled = selection.sampled.filter((state) =>
      processFps.has(state.fp)
    );
    const dueFps = new Set([...due, ...sampled].map((state) => state.fp));

    const canaryPool =
      options.limit !== undefined
        ? states.filter((state) => processFps.has(state.fp))
        : states;
    const canaries = pickCanaries(
      canaryPool,
      config.incremental.guard.canaryCount,
      {
        now,
        resultTtlHours: config.incremental.scheduler.resultTtlHours,
      }
    );
    const canaryFps = new Set(canaries.map((state) => state.fp));
    for (const canary of canaries) {
      if (store.getRaw(canary.fp)) dueFps.add(canary.fp);
    }

    const testStates = uniqueStates(
      [...states].filter((state) => dueFps.has(state.fp))
    );
    const l0Input: Array<{ fp: string; proxy: ClashProxy }> = [];
    for (const state of testStates) {
      const proxy = store.getRaw(state.fp);
      if (proxy) l0Input.push({ fp: state.fp, proxy });
    }

    const applyStaticFailure = (state: NodeState, error: string): void => {
      const failStreak = state.failStreak + 1;
      store.update(state.fp, {
        lastTest: now,
        testCnt: state.testCnt + 1,
        failStreak,
        lastStage: 'l0',
        lastError: error,
        nextTest: now + nextInterval(failStreak, successRate(state), random),
      });
    };

    const prepareMs = Math.round(performance.now() - started);
    const l0Started = performance.now();
    const l0 = config.incremental.l0.enabled
      ? await l0Filter(l0Input, {
          concurrency: config.incremental.l0.concurrency,
        })
      : { accepted: l0Input, rejected: [] };
    const l0Ms = Math.round(performance.now() - l0Started);
    for (const rejected of l0.rejected) {
      const state = store.get(rejected.fp);
      if (state) applyStaticFailure(state, rejected.reason);
    }

    const l1Mode = config.incremental.l1.mode;
    const l1Started = performance.now();
    const pendingFailures = new Map<string, PendingFailure>();
    const l1: { next: L1Item[]; outcomes: L1Outcome[] } =
      l1Mode === 'off'
        ? { next: l0.accepted, outcomes: [] }
        : await l1Filter(l0.accepted, {
            timeoutMs: config.incremental.l1.timeoutMs,
            concurrency: config.incremental.l1.concurrency,
            signal: options.signal,
            connect: deps.connect,
          });
    const l1Ms = Math.round(performance.now() - l1Started);

    let l1Passed = 0;
    let l1Failed = 0;
    let udpSkipped = 0;
    for (const outcome of l1.outcomes) {
      if (outcome.skipped) {
        udpSkipped++;
      } else if (outcome.ok) {
        l1Passed++;
      } else {
        l1Failed++;
        if (l1Mode === 'strict') {
          pendingFailures.set(outcome.fp, {
            fp: outcome.fp,
            stage: 'l1',
            error: outcome.error ?? 'L1 TCP 失败',
          });
        }
      }
    }

    const l2Started = performance.now();
    // advisory 不淘汰 L1 失败节点，只把 L1 通过/ UDP 节点排在前面。
    const l1NextFps = new Set(l1.next.map((item) => item.fp));
    const l2Source: L1Item[] =
      l1Mode === 'advisory'
        ? [...l0.accepted].sort(
            (a, b) => Number(l1NextFps.has(b.fp)) - Number(l1NextFps.has(a.fp))
          )
        : l1.next;
    const l2Items: L2Item[] = l2Source.map((item) => ({
      fp: item.fp,
      proxy: item.proxy,
      canary: canaryFps.has(item.fp),
    }));
    const proxyByFp = new Map(l2Source.map((item) => [item.fp, item.proxy]));

    const resolveBinary = (): { binary: string } | null => {
      if (deps.resolveMihomo) return deps.resolveMihomo(config.test);
      return resolveMihomoBinary(config.test, { deps: deps.mihomo });
    };
    const runTcp = async (
      items: readonly L2Item[],
      timeoutMs = config.incremental.l2.timeoutMs
    ): Promise<L2Outcome[]> => {
      const tcpTest = deps.tcpTest ?? testWithTcp;
      const results = await tcpTest(
        items.map((item) => item.proxy),
        {
          timeout: timeoutMs,
          concurrency:
            config.incremental.l2.instances * config.incremental.l2.concurrency,
          signal: options.signal,
        }
      );
      return items.map((item, index) =>
        resultToOutcome(
          item.fp,
          results[index] ?? { ok: false, error: 'TCP 未返回结果' }
        )
      );
    };

    let engine: 'mihomo' | 'tcp' = 'mihomo';
    let l2Outcomes: L2Outcome[] = [];
    const testDns = toMihomoDns(config.incremental.l2.dns);
    const binary = config.test.engine === 'tcp' ? null : resolveBinary();
    if (
      l2Items.length > 0 &&
      (config.test.engine === 'tcp' ||
        !config.incremental.l2.enabled ||
        !binary)
    ) {
      engine = 'tcp';
      if (!binary && config.test.engine !== 'tcp') {
        logger.warn('[incremental] 未找到 mihomo，L2 降级为 TCP');
      }
      l2Outcomes = await runTcp(l2Items);
    } else if (l2Items.length > 0 && binary) {
      try {
        l2Outcomes = await l2Test(
          l2Items,
          {
            mihomoPath: binary.binary,
            url: config.incremental.l2.url,
            timeoutMs: config.incremental.l2.timeoutMs,
            concurrency: config.incremental.l2.concurrency,
            instances: config.incremental.l2.instances,
            batchSize: config.incremental.l2.batchSize,
            groupDelay: config.incremental.l2.groupDelay,
            groupDelayTimeoutMs: config.incremental.l2.groupDelayTimeoutMs,
            groupDelayFallback: config.incremental.l2.groupDelayFallback,
            unifiedDelay: config.incremental.l2.unifiedDelay,
            logLevel: config.incremental.l2.logLevel,
            dns: testDns,
            signal: options.signal,
            deps: deps.mihomo,
          },
          { test: deps.l2Test }
        );
      } catch (error) {
        logger.warn(
          `[incremental] mihomo 测试失败，L2 降级为 TCP: ${(error as Error).message}`
        );
        engine = 'tcp';
        l2Outcomes = await runTcp(l2Items);
      }
    }
    const canaryOutcomes = l2Outcomes.filter((outcome) =>
      canaryFps.has(outcome.fp)
    );
    const verdict = canaryVerdict(
      canaryOutcomes,
      config.incremental.guard.canaryFailThreshold
    );
    if (!verdict.environmentOk) {
      logger.warn(
        `[incremental] 金丝雀失败率 ${(verdict.failureRate * 100).toFixed(1)}%，丢弃本轮网络失败记录`
      );
    }

    // HOT 节点首次 L2 失败时，用更长超时二次确认。
    const hotFailed = l2Outcomes.filter((outcome) => {
      if (outcome.ok || outcome.skipped || canaryFps.has(outcome.fp))
        return false;
      const state = store.get(outcome.fp);
      return (
        state !== undefined &&
        state.failStreak === 0 &&
        successRate(state) >= 0.8
      );
    });
    if (
      hotFailed.length > 0 &&
      verdict.environmentOk &&
      config.incremental.guard.retryTimeoutMs > 0 &&
      options.signal?.aborted !== true
    ) {
      const retryItems: Array<{ fp: string; proxy: ClashProxy }> = [];
      for (const outcome of hotFailed) {
        const proxy = proxyByFp.get(outcome.fp);
        if (proxy) retryItems.push({ fp: outcome.fp, proxy });
      }
      if (retryItems.length > 0) {
        const retryOutcomes =
          engine === 'mihomo' && binary
            ? await l2Test(
                retryItems,
                {
                  mihomoPath: binary.binary,
                  url: config.incremental.l2.url,
                  timeoutMs: config.incremental.guard.retryTimeoutMs,
                  concurrency: config.incremental.l2.concurrency,
                  instances: config.incremental.l2.instances,
                  batchSize: config.incremental.l2.batchSize,
                  groupDelay: config.incremental.l2.groupDelay,
                  groupDelayTimeoutMs:
                    config.incremental.l2.groupDelayTimeoutMs,
                  groupDelayFallback: config.incremental.l2.groupDelayFallback,
                  unifiedDelay: config.incremental.l2.unifiedDelay,
                  logLevel: config.incremental.l2.logLevel,
                  dns: testDns,
                  signal: options.signal,
                  deps: deps.mihomo,
                },
                { test: deps.l2Test }
              )
            : await runTcp(retryItems, config.incremental.guard.retryTimeoutMs);
        const retryFps = new Set(retryItems.map((item) => item.fp));
        l2Outcomes = [
          ...l2Outcomes.filter((outcome) => !retryFps.has(outcome.fp)),
          ...retryOutcomes,
        ];
      }
    }
    const l2Ms = Math.round(performance.now() - l2Started);

    const applySuccess = (fp: string, latency: number): void => {
      const state = store.get(fp);
      if (!state) return;
      const nextRate = (state.okCnt + 1) / (state.testCnt + 1);
      store.update(fp, {
        lastTest: now,
        lastOk: now,
        testCnt: state.testCnt + 1,
        okCnt: state.okCnt + 1,
        failStreak: 0,
        delayEwma: ewma(state.delayEwma, latency),
        lastStage: 'l2',
        lastError: undefined,
        nextTest: now + nextInterval(0, nextRate, random),
      });
    };
    const applyNetworkFailure = (failure: PendingFailure): void => {
      const state = store.get(failure.fp);
      if (!state) return;
      const failStreak = state.failStreak + 1;
      store.update(failure.fp, {
        lastTest: now,
        testCnt: state.testCnt + 1,
        failStreak,
        lastStage: failure.stage,
        lastError: failure.error,
        nextTest: now + nextInterval(failStreak, successRate(state), random),
      });
    };
    const applySkipped = (fp: string, error: string): void => {
      const state = store.get(fp);
      if (!state) return;
      store.update(fp, {
        lastTest: now,
        lastStage: 'l2',
        lastError: error,
        nextTest:
          now + nextInterval(state.failStreak, successRate(state), random),
      });
    };

    for (const outcome of l2Outcomes) {
      if (outcome.ok && outcome.latency !== undefined) {
        applySuccess(outcome.fp, outcome.latency);
      } else if (outcome.skipped) {
        applySkipped(outcome.fp, outcome.error ?? '引擎无法测试此节点');
      } else {
        pendingFailures.set(outcome.fp, {
          fp: outcome.fp,
          stage: 'l2',
          error: outcome.error ?? 'L2 延迟测试失败',
        });
      }
    }

    if (verdict.environmentOk) {
      for (const failure of pendingFailures.values()) {
        applyNetworkFailure(failure);
      }
    }

    const seen = new Set(deduped.items.map((item) => item.fp));
    let goneDeleted = 0;
    if (options.limit === undefined) {
      const gone = [...store.all()]
        .filter(
          (state) =>
            !seen.has(state.fp) &&
            now - state.lastSeen >
              config.incremental.scheduler.goneAfterDays * 86400
        )
        .map((state) => state.fp);
      goneDeleted = gone.length;
      store.deleteMany(gone);
    }

    const persistStarted = performance.now();
    const sampledFps = new Set(sampled.map((state) => state.fp));
    const sampledOutcomes: Array<{ ok: boolean; skipped?: boolean }> = [];
    for (const outcome of l2Outcomes) {
      if (sampledFps.has(outcome.fp)) sampledOutcomes.push(outcome);
    }
    for (const failure of pendingFailures.values()) {
      if (sampledFps.has(failure.fp)) sampledOutcomes.push({ ok: false });
    }
    const driftResult = nextDriftState(
      baseRatio,
      sampledOutcomes,
      config.incremental.guard.driftFailureThreshold,
      now
    );
    await saveDriftState(storeDir, driftResult);

    await store.flush();
    const exported = await exportAvailable(store, {
      dir: outputDir,
      now,
      resultTtlHours: config.incremental.scheduler.resultTtlHours,
      scoreProfile: config.incremental.scoring.profile,
      bypass,
    });

    let tested: IncrementalSummary['tested'];
    if (options.writeTested) {
      const result = await writeTestedSnapshot({
        dir: options.testedDir ?? path.join(sourceOutput, 'tested'),
        source,
        epoch: options.epoch,
        now,
        resultTtlHours: config.incremental.scheduler.resultTtlHours,
        config,
        engine,
        requestedEngine: config.test.engine,
        testUrl: config.incremental.l2.url,
        timeoutMs: config.incremental.l2.timeoutMs,
        concurrency: config.incremental.l2.concurrency,
        force: options.force,
        nodpFiles: read.entries,
        nodpMeta,
        store,
        availableFile: path.join(outputDir, 'available.json'),
        availableNodes: new Map(exported.nodes.map((node) => [node.fp, node])),
        availableFps: new Set(exported.nodes.map((node) => node.fp)),
        skippedFps: new Set(
          l2Outcomes
            .filter((outcome) => outcome.skipped)
            .map((outcome) => outcome.fp)
        ),
        signal: options.signal,
      });
      tested = result.summary;
    }
    const persistExportMs = Math.round(performance.now() - persistStarted);

    const l2Ok = l2Outcomes.filter((outcome) => outcome.ok).length;
    const l2Skipped = l2Outcomes.filter((outcome) => outcome.skipped).length;
    const elapsedMs = Math.round(performance.now() - started);
    const summary: IncrementalSummary = {
      source,
      inputDir,
      storeDir,
      outputDir,
      now,
      files: read.files,
      parsed: read.total,
      deduped: deduped.items.length,
      duplicates: deduped.duplicates,
      due: due.length,
      sampled: sampled.length,
      canaries: canaryFps.size,
      environmentOk: verdict.environmentOk,
      driftEscalated: driftResult.escalated,
      full,
      l0: {
        input: l0Input.length,
        accepted: l0.accepted.length,
        rejected: l0.rejected.length,
      },
      l1: {
        input: l1Mode === 'off' ? 0 : l0.accepted.length,
        passed: l1Passed,
        failed: l1Failed,
        udpSkipped,
        mode: l1Mode,
      },
      l2: {
        input: l2Items.length,
        ok: l2Ok,
        failed: l2Outcomes.length - l2Ok - l2Skipped,
        skipped: l2Skipped,
        engine,
      },
      exported: exported.count,
      goneDeleted,
      elapsedMs,
      timingsMs: {
        prepare: prepareMs,
        l0: l0Ms,
        l1: l1Ms,
        l2: l2Ms,
        persistExport: persistExportMs,
        total: elapsedMs,
      },
      ...(tested ? { tested } : {}),
    };

    logger.info(
      `[incremental] ${source}: 文件 ${summary.files}，解析 ${summary.parsed}，` +
        `去重 ${summary.deduped}（重复 ${summary.duplicates}）；` +
        `到期 ${summary.due}，抽样 ${summary.sampled}，金丝雀 ${summary.canaries}`
    );
    logger.info(
      `[incremental] L0 ${summary.l0.accepted}/${summary.l0.input}，` +
        `L1(${summary.l1.mode}) 通过 ${summary.l1.passed} 失败 ${summary.l1.failed} UDP ${summary.l1.udpSkipped}，` +
        `L2 ${engine} 可用 ${summary.l2.ok}/${summary.l2.input}，` +
        `导出 ${summary.exported}，耗时 ${summary.elapsedMs}ms ` +
        `(prepare ${summary.timingsMs.prepare}ms, L0 ${summary.timingsMs.l0}ms, ` +
        `L1 ${summary.timingsMs.l1}ms, L2 ${summary.timingsMs.l2}ms, ` +
        `persist/export ${summary.timingsMs.persistExport}ms)`
    );
    return summary;
  } finally {
    await lock?.release();
  }
}
