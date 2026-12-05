import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../../config/schema';
import { sanitizeFileName } from '../../downloader/filename';
import type { NodpMeta } from '../../dedupe/meta';
import { toYaml } from '../../output';
import type { TestFileSummary, TestSummary } from '../../tester';
import type { Engine } from '../../tester/types';
import {
  hashText,
  providersHash,
  testConfigHash,
  writeFileAtomic,
  writeTestedManifest,
} from '../../tester/manifest';
import type { ClashProxy } from '../../types';
import type { ReadNodpFile } from '../reader';
import { fingerprint } from '../fingerprint';
import type { NodeState, NodeStore } from '../types';
import type { ExportedNode } from './export';

export interface WriteTestedOptions {
  /** tested 目录 */
  dir: string;
  source: string;
  epoch?: number;
  /** Unix 秒，与增量缓存时间保持一致 */
  now: number;
  /** 结果复用时间 */
  resultTtlHours: number;
  config: Config;
  /** 实际使用的引擎 */
  engine: Engine;
  /** 请求的引擎（可能因内核缺失降级） */
  requestedEngine: Engine;
  testUrl?: string;
  timeoutMs: number;
  concurrency: number;
  force?: boolean;
  nodpFiles: readonly ReadNodpFile[];
  nodpMeta: NodpMeta;
  store: NodeStore;
  /** available.json 路径，用于报告中的对比信息 */
  availableFile?: string;
  /** 与 available.json 一致的导出节点（含 score/state） */
  availableNodes?: ReadonlyMap<string, ExportedNode>;
  /** 与 `available.yaml` 一致的可用节点集合；提供时不再单独判断状态 */
  availableFps?: ReadonlySet<string>;
  /** 本轮被引擎跳过的节点（例如 TCP 无法测试 UDP 协议） */
  skippedFps?: ReadonlySet<string>;
  signal?: AbortSignal;
  generatedAt?: string;
}

export interface WriteTestedResult {
  dir: string;
  summary: TestSummary;
}

let nextSnapshot = 1;

function abortError(): Error {
  const error = new Error('测速任务已取消');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError();
}

function snapshotId(epoch: number | undefined): string {
  return `${String(epoch ?? 0).padStart(6, '0')}-${Date.now()}-${process.pid}-${++nextSnapshot}`;
}

function isStateAvailable(
  state:
    | { lastStage?: string; lastOk: number | null; failStreak: number }
    | undefined,
  now: number,
  ttlHours: number
): boolean {
  if (!state) return false;
  if (state.lastStage !== 'l2') return false;
  if (state.lastOk === null) return false;
  if (state.failStreak !== 0) return false;
  return now - state.lastOk <= ttlHours * 3600;
}

function resolveProviderInfo(
  fileKey: string,
  proxyName: string,
  meta: NodpMeta,
  modeByProvider: ReadonlyMap<string, string>,
  modeByFile: ReadonlyMap<string, string>
): { provider: string | undefined; mode: string } {
  const provider = meta[fileKey]?.[proxyName];
  if (provider !== undefined) {
    return { provider, mode: modeByProvider.get(provider) ?? 'normal' };
  }
  return { provider: undefined, mode: modeByFile.get(fileKey) ?? 'normal' };
}

interface ResultRow {
  proxy: ClashProxy;
  fp: string;
  provider?: string;
  mode: string;
  state?: NodeState;
  availableNode?: ExportedNode;
  result: {
    ok: boolean;
    latency?: number;
    error?: string;
    skipped?: boolean;
    bypassed?: boolean;
    bypassReason?: string;
  };
}

function compactState(
  state: NodeState | undefined
): Record<string, unknown> | undefined {
  if (!state) return undefined;
  return {
    lastTest: state.lastTest,
    lastOk: state.lastOk,
    testCnt: state.testCnt,
    okCnt: state.okCnt,
    failStreak: state.failStreak,
    delayEwma: state.delayEwma,
    nextTest: state.nextTest,
    lastStage: state.lastStage,
    lastError: state.lastError,
  };
}

async function cleanupSnapshots(
  testedDir: string,
  keep: string
): Promise<void> {
  const root = path.join(testedDir, '.snapshots');
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return;
  }
  const keepSet = new Set<string>([keep]);
  const previous = names
    .filter((name) => name !== keep)
    .sort()
    .at(-1);
  if (previous) keepSet.add(previous);
  await Promise.all(
    names
      .filter((name) => !keepSet.has(name))
      .map((name) =>
        rm(path.join(root, name), { recursive: true, force: true })
      )
  );
}

async function cleanupOrphans(
  testedDir: string,
  keys: ReadonlySet<string>
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(testedDir);
  } catch {
    return;
  }
  const targets: string[] = [];
  for (const name of names) {
    if (name.endsWith('_tested.yaml')) {
      if (!keys.has(name.slice(0, -'_tested.yaml'.length))) targets.push(name);
    } else if (name.endsWith('_tested.report.json')) {
      if (!keys.has(name.slice(0, -'_tested.report.json'.length))) {
        targets.push(name);
      }
    }
  }
  await Promise.all(
    targets.map((name) => rm(path.join(testedDir, name), { force: true }))
  );
}

/**
 * 把增量测速结果写成与旧 Stage 3 兼容的 tested 快照。
 *
 * - 每个 `{key}_nodp.yaml` 对应一个 `{key}_tested.yaml`
 * - 只输出缓存中仍可用（lastOk 在 TTL 内且未连续失败）的节点
 * - provider mode=skipTest 的节点不测速，按原顺序追加
 * - manifest 最后写入；失败/取消时不提交
 */
export async function writeTestedSnapshot(
  options: WriteTestedOptions
): Promise<WriteTestedResult> {
  const { dir: testedDir, config, store } = options;
  const modeByProvider = new Map(
    config.providers.map((provider) => [provider.name, provider.mode])
  );
  const modeByFile = new Map(
    config.providers.map((provider) => [
      sanitizeFileName(provider.name),
      provider.mode,
    ])
  );
  const skippedFps = options.skippedFps ?? new Set<string>();
  const snapshot = snapshotId(options.epoch);
  const snapshotDir = path.join(testedDir, '.snapshots', snapshot);
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const testHash = testConfigHash(config);
  const expectedProvidersHash = providersHash(config.providers);
  const files: TestFileSummary[] = [];
  const manifestFiles: Array<{
    key: string;
    yaml: string;
    report: string;
    total: number;
    ok: number;
    bypassed: number;
    engine: Engine;
    sha256: string;
    reportSha256: string;
  }> = [];
  const pendingFlat: Array<{ key: string; yaml: string; report: string }> = [];
  const fileSummaries: Array<{
    key: string;
    total: number;
    ok: number;
    failed: number;
    skipped: number;
    bypassed: number;
  }> = [];
  const testedOkFps = new Set<string>();
  const providerByFp = new Map<string, string | null>();
  const nameByFp = new Map<string, string>();
  let committed = false;

  try {
    await mkdir(snapshotDir, { recursive: true });
    for (const file of options.nodpFiles) {
      throwIfAborted(options.signal);
      const rows: ResultRow[] = [];
      const good: Array<{ proxy: ClashProxy; latency: number }> = [];
      const bypass: ClashProxy[] = [];
      let failed = 0;
      let skipped = 0;

      for (const proxy of file.proxies) {
        const fp = fingerprint(proxy);
        const info = resolveProviderInfo(
          file.key,
          proxy.name,
          options.nodpMeta,
          modeByProvider,
          modeByFile
        );
        if (info.mode === 'unused') continue;
        const state = store.get(fp);
        const availableNode = options.availableNodes?.get(fp);
        providerByFp.set(fp, info.provider ?? null);
        nameByFp.set(fp, proxy.name);
        if (info.mode === 'skipTest') {
          bypass.push(proxy);
          testedOkFps.add(fp);
          rows.push({
            proxy,
            fp,
            provider: info.provider,
            mode: info.mode,
            state,
            availableNode,
            result: {
              ok: true,
              bypassed: true,
              bypassReason: 'provider skipTest',
            },
          });
          continue;
        }

        const isSkipped = skippedFps.has(fp);
        const isAvailable = availableNode
          ? true
          : options.availableFps
            ? options.availableFps.has(fp)
            : isStateAvailable(state, options.now, options.resultTtlHours);
        const ok = isAvailable && !isSkipped;
        if (ok) {
          const latency = state?.delayEwma ?? 0;
          good.push({ proxy, latency });
          testedOkFps.add(fp);
          rows.push({
            proxy,
            fp,
            provider: info.provider,
            mode: info.mode,
            state,
            availableNode,
            result: { ok: true, latency },
          });
        } else {
          if (isSkipped) skipped += 1;
          else failed += 1;
          rows.push({
            proxy,
            fp,
            provider: info.provider,
            mode: info.mode,
            state,
            availableNode,
            result: {
              ok: false,
              ...(isSkipped ? { skipped: true } : {}),
              error:
                state?.lastError ??
                (isSkipped ? '引擎无法测试此节点' : '未通过测速'),
            },
          });
        }
      }

      good.sort((a, b) => a.latency - b.latency);
      const selected = [...good.map((item) => item.proxy), ...bypass];
      const normal = rows.length - bypass.length;
      const total = rows.length;
      const ok = good.length + bypass.length;
      const yaml = toYaml(selected);
      const report = `${JSON.stringify(
        {
          config: {
            requestedEngine: options.requestedEngine,
            testUrl: options.testUrl,
            timeoutMs: options.timeoutMs,
            concurrency: options.concurrency,
            updateIntervalMs: config.updateInterval,
            cacheFingerprint: config.test.cacheFingerprint,
            force: Boolean(options.force),
            providerModes: Object.fromEntries(modeByProvider),
            engine: options.engine,
            incremental: true,
          },
          engine: options.engine,
          testUrl: options.testUrl,
          timeoutMs: options.timeoutMs,
          generatedAt,
          ...(options.availableFile
            ? {
                availableFile: path
                  .relative(testedDir, options.availableFile)
                  .split(path.sep)
                  .join('/'),
                availableCount: options.availableNodes?.size ?? null,
              }
            : {}),
          total,
          tested: normal,
          bypassed: bypass.length,
          ok,
          failed,
          skipped,
          results: rows.map(
            ({ proxy, fp, provider, mode, state, availableNode, result }) => ({
              name: proxy.name,
              type: proxy.type,
              server: proxy.server,
              port: proxy.port,
              fp,
              provider: provider ?? null,
              mode,
              available: result.ok === true,
              ...(availableNode
                ? {
                    score: availableNode.score,
                    latencyConfidence: availableNode.latencyConfidence,
                    speedSource: availableNode.speedSource,
                  }
                : {}),
              ...(compactState(state) ? { state: compactState(state) } : {}),
              ...result,
            })
          ),
        },
        null,
        2
      )}\n`;

      const yamlName = `${file.key}_tested.yaml`;
      const reportName = `${file.key}_tested.report.json`;
      await writeFileAtomic(path.join(snapshotDir, yamlName), yaml);
      await writeFileAtomic(path.join(snapshotDir, reportName), report);

      manifestFiles.push({
        key: file.key,
        yaml: `.snapshots/${snapshot}/${yamlName}`,
        report: `.snapshots/${snapshot}/${reportName}`,
        total,
        ok,
        bypassed: bypass.length,
        engine: options.engine,
        sha256: hashText(yaml),
        reportSha256: hashText(report),
      });
      files.push({
        key: file.key,
        total,
        ok,
        path: path.join(testedDir, yamlName),
        reportPath: path.join(testedDir, reportName),
        engine: options.engine,
        bypassed: bypass.length,
        cached: false,
      });
      pendingFlat.push({ key: file.key, yaml, report });
      fileSummaries.push({
        key: file.key,
        total,
        ok,
        failed,
        skipped,
        bypassed: bypass.length,
      });
    }

    throwIfAborted(options.signal);
    await writeTestedManifest(testedDir, {
      version: 1,
      source: options.source,
      epoch: options.epoch ?? 0,
      generatedAt,
      providersHash: expectedProvidersHash,
      testHash,
      files: manifestFiles,
    });
    committed = true;

    for (const item of pendingFlat) {
      await writeFileAtomic(
        path.join(testedDir, `${item.key}_tested.yaml`),
        item.yaml
      );
      await writeFileAtomic(
        path.join(testedDir, `${item.key}_tested.report.json`),
        item.report
      );
    }

    const availableEntries = options.availableNodes
      ? [...options.availableNodes.values()]
      : [];
    const missingFromTested = availableEntries
      .filter((node) => !testedOkFps.has(node.fp))
      .map((node) => ({
        fp: node.fp,
        name: node.proxy.name,
        provider: providerByFp.get(node.fp) ?? null,
        reason: skippedFps.has(node.fp)
          ? 'skipped by engine'
          : 'missing from tested snapshot',
        score: node.score,
        latencyConfidence: node.latencyConfidence,
        state: compactState(node.state),
      }));
    const extraInTested = [...testedOkFps]
      .filter((fp) => !options.availableNodes?.has(fp))
      .map((fp) => ({
        fp,
        name: nameByFp.get(fp) ?? null,
        provider: providerByFp.get(fp) ?? null,
      }));
    const comparisonFile = path.join(testedDir, 'incremental-comparison.json');
    await writeFileAtomic(
      comparisonFile,
      `${JSON.stringify(
        {
          version: 1,
          source: options.source,
          generatedAt,
          force: Boolean(options.force),
          engine: options.engine,
          availableFile: options.availableFile
            ? path
                .relative(testedDir, options.availableFile)
                .split(path.sep)
                .join('/')
            : null,
          availableCount: options.availableNodes?.size ?? null,
          testedOk: testedOkFps.size,
          matched: availableEntries.filter((node) => testedOkFps.has(node.fp))
            .length,
          missingFromTested,
          extraInTested,
          files: fileSummaries,
        },
        null,
        2
      )}\n`
    );

    await cleanupOrphans(testedDir, new Set(files.map((file) => file.key)));
    await cleanupSnapshots(testedDir, snapshot);
    return { dir: testedDir, summary: { engine: options.engine, files } };
  } finally {
    if (!committed) {
      await rm(snapshotDir, { recursive: true, force: true }).catch(
        () => undefined
      );
    }
  }
}
