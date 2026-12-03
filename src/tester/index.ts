import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Config, ProviderMode } from '../config/schema';
import { NODP_META_FILE, readNodpMeta, type NodpMeta } from '../dedupe/meta';
import { listFiles, toYaml } from '../output';
import { parseClashYaml } from '../parser/yaml';
import type { ClashProxy } from '../types';
import { logger } from '../utils/logger';
import { singleFlight } from '../utils/single-flight';
import {
  fingerprintText,
  loadTestCache,
  saveTestCache,
  testCacheAge,
  testCacheFile,
  type TestCacheEntry,
} from './cache';
import { MIHOMO_TEST_CONFIG, testWithMihomo, type MihomoDeps } from './mihomo';
import { resolveMihomoBinary } from './mihomo-binary';
import { testWithTcp } from './tcp';
import type { Engine, TestResult } from './types';
import {
  hashFile,
  providersHash,
  readTestedManifest,
  testConfigHash,
  writeFileAtomic,
  writeTestedManifest,
} from './manifest';

export type { Engine, TestResult } from './types';

export interface TestOptions {
  /** 覆盖 config.test.engine */
  engine?: Engine;
  /** 忽略 Stage 3 测速缓存，强制重新测试 */
  force?: boolean;
  /** 测试注入：mihomo 的 spawn/spawnSync/fetch 和启动超时 */
  mihomoDeps?: MihomoDeps;
  /** 测试注入：TCP 测试函数 */
  tcpTest?: typeof testWithTcp;
  /** 来源 id，用于 tested manifest */
  sourceId?: string;
  /** 取消信号；取消时不得提交 manifest */
  signal?: AbortSignal;
  /** 当前来源执行代号，用于排查旧任务 */
  epoch?: number;
}

export interface TestFileSummary {
  key: string;
  total: number;
  ok: number;
  path: string;
  reportPath: string;
  /** 该文件结果实际使用的引擎（缓存文件可能与本次新测文件不同） */
  engine: Engine;
  /** 未经测速直接保留的节点数 */
  bypassed: number;
  cached: boolean;
  cacheAgeMs?: number;
}

export interface TestSummary {
  engine: Engine;
  files: TestFileSummary[];
}

interface NodpInput {
  key: string;
  normal: ClashProxy[];
  bypass: ClashProxy[];
  fingerprint?: string;
  providerModesHash: string;
}

interface CachedFile {
  entry: TestCacheEntry;
  ageMs: number;
}

interface FreshFile {
  total: number;
  ok: number;
  bypassed: number;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function abortError(): Error {
  const error = new Error('测速任务已取消');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError();
}

const injectionIds = new WeakMap<object, number>();
let nextInjectionId = 1;
let nextSnapshot = 1;

function injectionId(value: object | undefined): string {
  if (!value) return '-';
  let id = injectionIds.get(value);
  if (id === undefined) {
    id = nextInjectionId++;
    injectionIds.set(value, id);
  }
  return String(id);
}

async function testRunKey(
  config: Config,
  options: TestOptions
): Promise<string> {
  const nodpDir = path.join(config.outputDir, 'nodp');
  const names = await listFiles(nodpDir, '_nodp.yaml');
  const files = await Promise.all(
    names.map(async (name) => {
      const info = await stat(path.join(nodpDir, name));
      return { name, size: info.size, mtimeMs: info.mtimeMs };
    })
  );
  const meta = await stat(path.join(nodpDir, NODP_META_FILE)).catch(() => null);

  return `testProxies\n${JSON.stringify({
    outputDir: path.resolve(config.outputDir),
    updateIntervalMs: config.updateInterval,
    requestedEngine: options.engine ?? config.test.engine,
    force: Boolean(options.force),
    test: config.test,
    providers: config.providers.map(({ name, mode }) => ({ name, mode })),
    files,
    meta: meta ? { size: meta.size, mtimeMs: meta.mtimeMs } : null,
    injections: [injectionId(options.tcpTest), injectionId(options.mihomoDeps)],
  })}`;
}

function testConfigSnapshot(
  requestedEngine: Engine,
  t: Config['test'],
  providers: Config['providers'],
  updateIntervalMs: number,
  cacheFingerprint: boolean,
  force: boolean
): Record<string, unknown> {
  return {
    requestedEngine,
    testUrl: t.url,
    timeoutMs: t.timeout,
    concurrency: t.concurrency,
    updateIntervalMs,
    cacheFingerprint,
    force,
    providerModes: Object.fromEntries(
      providers.map((provider) => [provider.name, provider.mode])
    ),
    ...(requestedEngine === 'mihomo' ? { mihomo: MIHOMO_TEST_CONFIG } : {}),
  };
}

function providerModesHash(
  proxies: readonly ClashProxy[],
  providerByNode: Record<string, string> | undefined,
  modeByProvider: Map<string, ProviderMode>
): string {
  const pairs = new Set<string>();
  for (const proxy of proxies) {
    const provider = providerByNode?.[proxy.name];
    const mode = provider
      ? (modeByProvider.get(provider) ?? 'normal')
      : 'normal';
    pairs.add(`${provider ?? ''}:${mode}`);
  }
  return fingerprintText([...pairs].sort().join('\n'));
}

async function fileExists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** 删除已不存在的 _nodp.yaml 对应的 tested 产物。 */
async function cleanupOrphanFiles(
  testedDir: string,
  keys: Set<string>
): Promise<void> {
  for (const suffix of ['_tested.yaml', '_tested.report.json'] as const) {
    for (const name of await listFiles(testedDir, suffix)) {
      const key = name.slice(0, -suffix.length);
      if (!keys.has(key)) {
        await rm(path.join(testedDir, name), { force: true });
      }
    }
  }
}

function cleanupOrphanCache(
  cache: Map<string, TestCacheEntry>,
  keys: Set<string>
): boolean {
  let dirty = false;
  for (const key of [...cache.keys()]) {
    if (!keys.has(key)) {
      cache.delete(key);
      dirty = true;
    }
  }
  return dirty;
}

async function persistCacheIfNeeded(
  testedDir: string,
  cache: Map<string, TestCacheEntry>,
  interval: number,
  dirty: boolean
): Promise<void> {
  if (interval > 0 && dirty) {
    try {
      await saveTestCache(testedDir, cache);
    } catch (e) {
      logger.warn(`[test] 写入测速缓存失败: ${errorMessage(e)}`);
    }
  }
}

interface ManifestRefs {
  yaml: string;
  report: string;
}

function flatTestedPaths(testedDir: string, key: string): ManifestRefs {
  return {
    yaml: `${key}_tested.yaml`,
    report: `${key}_tested.report.json`,
  };
}

function snapshotId(options: TestOptions): string {
  const epoch = String(options.epoch ?? 0).padStart(6, '0');
  return `${epoch}-${Date.now()}-${process.pid}-${++nextSnapshot}`;
}

async function copyFileAtomic(source: string, dest: string): Promise<void> {
  const text = await readFile(source, 'utf8');
  await writeFileAtomic(dest, text);
}

async function cleanupSnapshots(
  testedDir: string,
  keep?: string
): Promise<void> {
  const root = path.join(testedDir, '.snapshots');
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return;
  }
  const keepSet = new Set<string>();
  if (keep) keepSet.add(keep);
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

async function writeManifest(
  testedDir: string,
  config: Config,
  options: TestOptions,
  files: TestSummary['files'],
  refs?: Map<string, ManifestRefs>
): Promise<void> {
  const manifestFiles = await Promise.all(
    files.map(async (file) => {
      const ref = refs?.get(file.key) ?? {
        yaml: path.basename(file.path),
        report: path.basename(file.reportPath),
      };
      const yamlPath = path.join(testedDir, ref.yaml);
      const reportPath = path.join(testedDir, ref.report);
      return {
        key: file.key,
        yaml: ref.yaml,
        report: ref.report,
        total: file.total,
        ok: file.ok,
        bypassed: file.bypassed,
        engine: file.engine,
        sha256: await hashFile(yamlPath),
        reportSha256: await hashFile(reportPath),
      };
    })
  );
  await writeTestedManifest(testedDir, {
    version: 1,
    source: options.sourceId ?? 'custom',
    epoch: options.epoch ?? 0,
    generatedAt: new Date().toISOString(),
    providersHash: providersHash(config.providers),
    testHash: testConfigHash(config),
    files: manifestFiles,
  });
}

async function manifestMatches(
  testedDir: string,
  config: Config,
  options: TestOptions,
  files: TestSummary['files']
): Promise<boolean> {
  const manifest = await readTestedManifest(testedDir).catch(() => null);
  if (!manifest) return false;
  if (manifest.source !== (options.sourceId ?? 'custom')) return false;
  if (manifest.providersHash !== providersHash(config.providers)) return false;
  if (manifest.testHash !== testConfigHash(config)) return false;
  if (manifest.files.length !== files.length) return false;

  const expected = new Map(files.map((file) => [file.key, file]));
  for (const item of manifest.files) {
    const file = expected.get(item.key);
    if (!file || item.total !== file.total || item.ok !== file.ok) return false;
    if (item.bypassed !== file.bypassed || item.engine !== file.engine) {
      return false;
    }
    const sha = await hashFile(path.join(testedDir, item.yaml)).catch(
      () => null
    );
    if (sha !== item.sha256) return false;
    const reportSha = await hashFile(path.join(testedDir, item.report)).catch(
      () => null
    );
    if (reportSha !== item.reportSha256) return false;
  }
  return true;
}

/**
 * Stage 3：读 output/nodp/*_nodp.yaml → 按文件判断缓存 → 只测未命中文件 →
 * 写 output/tested/{key}_tested.yaml 和 {key}_tested.report.json。
 * 所有未命中文件的节点一起测，只启动一次内核。
 * 同一进程内，相同有效配置和输入文件的并发调用共享同一个执行结果。
 */
export async function testProxies(
  config: Config,
  options: TestOptions = {}
): Promise<TestSummary> {
  const key = await testRunKey(config, options);
  return singleFlight(key, () => runTestProxies(config, options));
}

async function runTestProxies(
  config: Config,
  options: TestOptions
): Promise<TestSummary> {
  throwIfAborted(options.signal);
  const nodpDir = path.join(config.outputDir, 'nodp');
  const testedDir = path.join(config.outputDir, 'tested');
  const names = await listFiles(nodpDir, '_nodp.yaml');
  const t = config.test;
  const requestedEngine = options.engine ?? t.engine;
  const tcpTest = options.tcpTest ?? testWithTcp;
  const interval = config.updateInterval;
  const useFingerprint = t.cacheFingerprint;
  const now = Date.now();
  const testHash = testConfigHash(config);
  const configSnapshot = testConfigSnapshot(
    requestedEngine,
    t,
    config.providers,
    interval,
    useFingerprint,
    Boolean(options.force)
  );
  logger.info(`[test] 配置: ${JSON.stringify(configSnapshot)}`);

  let cache = new Map<string, TestCacheEntry>();
  if (interval > 0) {
    try {
      cache = await loadTestCache(testedDir);
    } catch (e) {
      logger.warn(`[test] 读取测速缓存失败，忽略: ${errorMessage(e)}`);
      await rm(testCacheFile(testedDir), { force: true }).catch(
        () => undefined
      );
    }
  }

  let nodpMeta: NodpMeta = {};
  try {
    nodpMeta = await readNodpMeta(nodpDir);
  } catch (e) {
    logger.warn(
      `[test] 读取 nodp 元数据失败，按 normal 处理: ${errorMessage(e)}`
    );
  }
  const modeByProvider = new Map<string, ProviderMode>(
    config.providers.map((provider) => [provider.name, provider.mode])
  );
  if (
    Object.keys(nodpMeta).length === 0 &&
    config.providers.some((provider) => provider.mode === 'skipTest')
  ) {
    logger.warn(
      '[test] 缺少 nodp 元数据，无法识别 skipTest 来源；请先运行 dedupe，当前按 normal 处理。'
    );
  }

  const inputs: NodpInput[] = [];
  for (const name of names) {
    const key = name.slice(0, -'_nodp.yaml'.length);
    const text = await readFile(path.join(nodpDir, name), 'utf8');
    const proxies = parseClashYaml(text);
    const providerByNode = nodpMeta[key];
    const normal: ClashProxy[] = [];
    const bypass: ClashProxy[] = [];
    let unused = 0;
    for (const proxy of proxies) {
      const provider = providerByNode?.[proxy.name];
      const mode = provider
        ? (modeByProvider.get(provider) ?? 'normal')
        : 'normal';
      if (mode === 'unused') unused++;
      else if (mode === 'skipTest') bypass.push(proxy);
      else normal.push(proxy);
    }
    if (unused > 0) {
      logger.info(`[test] ${key}: 忽略 unused 节点 ${unused} 个`);
    }
    if (normal.length === 0 && bypass.length === 0) continue;

    inputs.push({
      key,
      normal,
      bypass,
      fingerprint: useFingerprint ? fingerprintText(text) : undefined,
      providerModesHash: providerModesHash(
        proxies,
        providerByNode,
        modeByProvider
      ),
    });
  }

  const keys = new Set(inputs.map((input) => input.key));

  if (inputs.length === 0) {
    logger.warn(`[test] ${nodpDir} 下没有 *_nodp.yaml（先运行 dedupe？）`);
    throwIfAborted(options.signal);
    await writeManifest(testedDir, config, options, []);
    await cleanupOrphanFiles(testedDir, new Set());
    const dirty = cleanupOrphanCache(cache, new Set());
    await persistCacheIfNeeded(testedDir, cache, interval, dirty);
    return { engine: requestedEngine, files: [] };
  }

  const cachedByKey = new Map<string, CachedFile>();
  const stale: NodpInput[] = [];

  for (const input of inputs) {
    const entry = cache.get(input.key);
    let ageMs: number | null = null;

    if (entry && !options.force) {
      ageMs = testCacheAge(entry, {
        now,
        interval,
        requestedEngine,
        testUrl: t.url,
        timeoutMs: t.timeout,
        providerModesHash: input.providerModesHash,
        testHash,
        fingerprint: input.fingerprint,
      });

      if (ageMs !== null) {
        const yamlPath = path.join(testedDir, `${input.key}_tested.yaml`);
        const reportPath = path.join(
          testedDir,
          `${input.key}_tested.report.json`
        );
        if (!(await fileExists(yamlPath)) || !(await fileExists(reportPath))) {
          ageMs = null;
        }
      }
    }

    if (entry && ageMs !== null) {
      cachedByKey.set(input.key, { entry, ageMs });
    } else {
      stale.push(input);
      cache.delete(input.key);
    }
  }

  if (stale.length === 0) {
    logger.info(`[test] 全部命中测速缓存，跳过测速（${inputs.length} 个文件）`);
    const files: TestSummary['files'] = inputs.map((input) => {
      const cached = cachedByKey.get(input.key)!;
      logger.info(
        `[test] ${input.key}: 可用 ${cached.entry.ok}/${cached.entry.total}` +
          `（缓存，${Math.round(cached.ageMs / 1000)}s 前` +
          `${cached.entry.bypassed > 0 ? `，bypass ${cached.entry.bypassed}` : ''}）`
      );
      return {
        key: input.key,
        total: cached.entry.total,
        ok: cached.entry.ok,
        bypassed: cached.entry.bypassed,
        path: path.join(testedDir, `${input.key}_tested.yaml`),
        reportPath: path.join(testedDir, `${input.key}_tested.report.json`),
        engine: cached.entry.engine,
        cached: true,
        cacheAgeMs: cached.ageMs,
      };
    });
    throwIfAborted(options.signal);
    if (!(await manifestMatches(testedDir, config, options, files))) {
      await writeManifest(testedDir, config, options, files);
    } else {
      logger.info('[test] 全部命中缓存，保留现有 tested manifest 时间');
    }
    await cleanupOrphanFiles(testedDir, keys);
    const dirty = cleanupOrphanCache(cache, keys);
    await persistCacheIfNeeded(testedDir, cache, interval, dirty);
    throwIfAborted(options.signal);
    return {
      engine: requestedEngine,
      files,
    };
  }

  const staleNormalProxies = stale.flatMap((input) => input.normal);
  const staleBypassed = stale.reduce(
    (total, input) => total + input.bypass.length,
    0
  );
  throwIfAborted(options.signal);
  let runEngine: Engine = requestedEngine;
  let mihomoBinary: string | undefined;
  if (staleNormalProxies.length > 0 && runEngine === 'mihomo') {
    const selected = resolveMihomoBinary(t, { deps: options.mihomoDeps });
    if (selected) {
      mihomoBinary = selected.binary;
      logger.info(`[test] mihomo: ${selected.binary}（${selected.source}）`);
    } else {
      logger.warn(
        '[test] 未找到可用的 mihomo（mihomoPaths / mihomoPath / PATH 均不可用），' +
          '降级为 TCP 探测：只能判断端口是否连得通，不代表代理可用。'
      );
      runEngine = 'tcp';
    }
  }

  logger.info(
    `[test] engine=${runEngine}，缓存命中 ${cachedByKey.size} 个文件，` +
      `需测速 ${stale.length} 个文件 / ${staleNormalProxies.length} 个节点，` +
      `bypass ${staleBypassed} 个节点`
  );

  let results: TestResult[] = [];
  if (staleNormalProxies.length > 0) {
    try {
      if (runEngine === 'mihomo') {
        try {
          results = await testWithMihomo(
            staleNormalProxies,
            {
              ...t,
              mihomoPath: mihomoBinary!,
              signal: options.signal,
            },
            options.mihomoDeps
          );
        } catch (e) {
          if (
            options.signal?.aborted ||
            (e instanceof Error && e.name === 'AbortError')
          ) {
            throw e;
          }
          logger.warn(
            `[test] mihomo 测试失败，降级为 TCP 探测: ${errorMessage(e)}`
          );
          runEngine = 'tcp';
          results = await tcpTest(staleNormalProxies, {
            ...t,
            signal: options.signal,
          });
        }
      } else {
        results = await tcpTest(staleNormalProxies, {
          ...t,
          signal: options.signal,
        });
      }
      throwIfAborted(options.signal);
    } catch (e) {
      if (interval > 0 && !options.signal?.aborted) {
        await saveTestCache(testedDir, cache).catch((saveError: unknown) => {
          logger.warn(`[test] 写入测速缓存失败: ${errorMessage(saveError)}`);
        });
      }
      throw e;
    }
  } else {
    logger.info('[test] 本次仅有 skipTest 节点，不启动测速引擎');
  }

  const freshByKey = new Map<string, FreshFile>();
  const at = Date.now();
  let offset = 0;
  let skippedTotal = 0;
  const snapshot = snapshotId(options);
  const snapshotDir = path.join(testedDir, '.snapshots', snapshot);
  const refs = new Map<string, ManifestRefs>();
  let committed = false;

  try {
    await mkdir(snapshotDir, { recursive: true });

    for (const input of stale) {
      throwIfAborted(options.signal);
      const rs = results.slice(offset, offset + input.normal.length);
      offset += input.normal.length;
      const normalRows = input.normal.map((proxy, i) => ({
        proxy,
        result: rs[i]!,
      }));
      const good = normalRows
        .filter((row) => row.result.ok)
        .sort(
          (a, b) =>
            (a.result.latency ?? Infinity) - (b.result.latency ?? Infinity)
        );
      const bypassRows = input.bypass.map((proxy) => ({
        proxy,
        result: {
          ok: true,
          bypassed: true,
          bypassReason: 'provider skipTest',
        } satisfies TestResult,
      }));
      skippedTotal += normalRows.filter((row) => row.result.skipped).length;
      const tested = normalRows.length;
      const bypassed = bypassRows.length;
      const ok = good.length + bypassed;

      const flat = flatTestedPaths(testedDir, input.key);
      const yamlPath = path.join(snapshotDir, flat.yaml);
      const reportPath = path.join(snapshotDir, flat.report);
      await writeFileAtomic(
        yamlPath,
        toYaml([...good.map((row) => row.proxy), ...input.bypass])
      );
      await writeFileAtomic(
        reportPath,
        JSON.stringify(
          {
            config: {
              ...configSnapshot,
              engine: runEngine,
              ...(mihomoBinary ? { mihomoBinary } : {}),
            },
            engine: runEngine,
            testUrl: runEngine === 'mihomo' ? t.url : undefined,
            timeoutMs: t.timeout,
            generatedAt: new Date().toISOString(),
            total: tested + bypassed,
            tested,
            bypassed,
            ok,
            failed: normalRows.filter(
              (row) => !row.result.ok && !row.result.skipped
            ).length,
            skipped: normalRows.filter((row) => row.result.skipped).length,
            results: [...normalRows, ...bypassRows].map(
              ({ proxy, result }) => ({
                name: proxy.name,
                type: proxy.type,
                server: proxy.server,
                port: proxy.port,
                ...result,
              })
            ),
          },
          null,
          2
        )
      );
      refs.set(input.key, {
        yaml: path.relative(testedDir, yamlPath).split(path.sep).join('/'),
        report: path.relative(testedDir, reportPath).split(path.sep).join('/'),
      });

      freshByKey.set(input.key, {
        total: tested + bypassed,
        ok,
        bypassed,
      });
      cache.set(input.key, {
        at,
        requestedEngine,
        engine: runEngine,
        testUrl: t.url,
        timeoutMs: t.timeout,
        providerModesHash: input.providerModesHash,
        testHash,
        ...(input.fingerprint !== undefined
          ? { fingerprint: input.fingerprint }
          : {}),
        total: tested + bypassed,
        ok,
        bypassed,
      });
      logger.info(
        `[test] ${input.key}: 可用 ${ok}/${tested + bypassed}` +
          `（测速 ${good.length}/${tested}，bypass ${bypassed}）`
      );
    }

    for (const input of inputs) {
      if (!cachedByKey.has(input.key)) continue;
      const flat = flatTestedPaths(testedDir, input.key);
      const yamlPath = path.join(snapshotDir, flat.yaml);
      const reportPath = path.join(snapshotDir, flat.report);
      await copyFileAtomic(path.join(testedDir, flat.yaml), yamlPath);
      await copyFileAtomic(path.join(testedDir, flat.report), reportPath);
      refs.set(input.key, {
        yaml: path.relative(testedDir, yamlPath).split(path.sep).join('/'),
        report: path.relative(testedDir, reportPath).split(path.sep).join('/'),
      });
    }

    if (skippedTotal > 0) {
      logger.warn(
        `[test] ${skippedTotal} 个 UDP 协议节点（hysteria/tuic/wireguard）tcp 引擎无法测试，已不在 tested 文件中，详见 report。`
      );
    }

    const files: TestSummary['files'] = inputs.map((input) => {
      const cached = cachedByKey.get(input.key);
      if (cached) {
        logger.info(
          `[test] ${input.key}: 可用 ${cached.entry.ok}/${cached.entry.total}` +
            `（缓存，${Math.round(cached.ageMs / 1000)}s 前` +
            `${cached.entry.bypassed > 0 ? `，bypass ${cached.entry.bypassed}` : ''}）`
        );
        return {
          key: input.key,
          total: cached.entry.total,
          ok: cached.entry.ok,
          bypassed: cached.entry.bypassed,
          path: path.join(testedDir, `${input.key}_tested.yaml`),
          reportPath: path.join(testedDir, `${input.key}_tested.report.json`),
          engine: cached.entry.engine,
          cached: true,
          cacheAgeMs: cached.ageMs,
        };
      }

      const fresh = freshByKey.get(input.key)!;
      return {
        key: input.key,
        total: fresh.total,
        ok: fresh.ok,
        bypassed: fresh.bypassed,
        path: path.join(testedDir, `${input.key}_tested.yaml`),
        reportPath: path.join(testedDir, `${input.key}_tested.report.json`),
        engine: runEngine,
        cached: false,
      };
    });

    throwIfAborted(options.signal);
    await writeManifest(testedDir, config, options, files, refs);
    committed = true;

    for (const [key, ref] of refs) {
      const flat = flatTestedPaths(testedDir, key);
      await copyFileAtomic(
        path.join(testedDir, ref.yaml),
        path.join(testedDir, flat.yaml)
      );
      await copyFileAtomic(
        path.join(testedDir, ref.report),
        path.join(testedDir, flat.report)
      );
    }

    await cleanupOrphanFiles(testedDir, keys);
    await cleanupSnapshots(testedDir, snapshot);
    const dirty = cleanupOrphanCache(cache, keys);
    await persistCacheIfNeeded(
      testedDir,
      cache,
      interval,
      interval > 0 || dirty
    );
    throwIfAborted(options.signal);

    return {
      engine: runEngine,
      files,
    };
  } finally {
    if (!committed) {
      await rm(snapshotDir, { recursive: true, force: true }).catch(
        () => undefined
      );
    }
  }
}
