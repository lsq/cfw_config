import { loadGithubProxyConfig } from '../../config/load';
import type {
  GithubProxySource,
  JsonSource,
  TsArraySource,
} from '../../config/schema';
import { selectDueItems } from '../../incremental/scheduler/select-due';
import { logger } from '../../utils/logger';
import { describeError, getFetchImplId } from '../../utils/fetch';
import { singleFlight } from '../../utils/single-flight';
import { fetchJsonSource } from './adapters/json';
import { fetchTsArraySource } from './adapters/ts-array';
import {
  cacheKeyOf,
  GithubProxyCache,
  latencyKeyOf,
  type CacheHit,
  type CacheOptions,
  type LatencyHit,
} from './cache';
import { measureProxy, type MeasureResult } from './latency';
import { mergeCandidates, normalizeProxyUrl } from './normalize';
import {
  applyProxyFailure,
  applyProxySuccess,
  newProxyState,
  pickProxyCanaries,
  rankProxyStates,
  selectGoneProxies,
  touchProxyState,
  SCORE_VERSION,
  type ProxyState,
} from './state';
import type { MergedCandidate, ProxyCandidate, RankedProxy } from './types';

export type { RankedProxy, ProxyCandidate, MergedCandidate } from './types';
export type { ProxyState } from './state';

export interface GithubProxyOptions {
  /** 优先级最高；不传则用 githubProxy.yaml 里的值，再默认 true */
  skipApiFailed?: boolean;
  /** 测试时注入 */
  fetchImpl?: typeof fetch;
  /** 测试/长进程注入当前时间；默认 Date.now */
  now?: () => number;
  /** 缓存锁的调优参数，测试时可缩短等待；一般无需设置 */
  cacheOptions?: CacheOptions;
  /** 忽略 nextTest 与 latency 缓存，本轮全量重测 */
  force?: boolean;
  /** 测试时注入随机数（抖动/抽样） */
  random?: () => number;
}

/** 代理状态用秒级时间戳，与 incremental 的 NodeState 对齐。 */
const toSeconds = (ms: number): number => Math.floor(ms / 1000);

interface Measured {
  url: string;
  result: MeasureResult;
}

/**
 * 取得按本机延迟与历史稳定性排序的 GitHub 代理前缀列表。
 * 1. 并发请求 json 源；2. 取 ts-array 源（直连失败则用前面得到的代理重试）；
 * 3. 规范化合并去重；4. 按 skipApiFailed 预过滤；
 * 5. 增量测速：只测到期代理 + 未到期抽样 + 金丝雀，其余沿用历史 EWMA；
 * 6. 按 score 降序输出 TTL 内可用的代理。
 */
export async function getRankedGithubProxies(
  configPath: string,
  options: GithubProxyOptions = {}
): Promise<RankedProxy[]> {
  const cfg = await loadGithubProxyConfig(configPath);
  const skipApiFailed = options.skipApiFailed ?? cfg.skipApiFailed;
  const { fetchImpl } = options;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const flightFetchId = getFetchImplId(fetchImpl ?? fetch);

  const jsonSources = cfg.providers.filter(
    (p): p is JsonSource => p.type === 'json'
  );
  const tsSources = cfg.providers.filter(
    (p): p is TsArraySource => p.type === 'ts-array'
  );

  const cache =
    cfg.updateInterval > 0
      ? new GithubProxyCache(cfg.cacheFile, options.cacheOptions)
      : null;
  if (cache) {
    try {
      await cache.load();
    } catch (e) {
      logger.warn(`[github-proxy] 读取缓存失败，忽略: ${describeError(e)}`);
    }
  }

  const cacheHit = (src: GithubProxySource): CacheHit | null =>
    cache ? cache.get(cacheKeyOf(src), now(), cfg.updateInterval) : null;
  const cacheStore = (
    src: GithubProxySource,
    items: ProxyCandidate[]
  ): void => {
    cache?.set(cacheKeyOf(src), items, now());
  };
  const cacheLabel = (hit: CacheHit): string =>
    `缓存，${Math.round(hit.ageMs / 1000)}s 前`;
  const flushCache = async (): Promise<void> => {
    if (!cache) return;
    try {
      await cache.flush();
    } catch (e) {
      logger.warn(`[github-proxy] 写入缓存失败: ${describeError(e)}`);
    }
  };

  /**
   * 候选为空或本轮没有任何可用代理时的兜底项。
   * 不写 latency 缓存，也不参与 latencyKeyOf，避免把「本轮全挂」固化进缓存。
   */
  const fallbackList = (reason: string): RankedProxy[] => {
    const url = cfg.fallback ? normalizeProxyUrl(cfg.fallback) : null;
    if (!url) return [];
    logger.warn(`[github-proxy] ${reason}；使用 fallback: ${url}`);
    return [{ url, latency: 0, source: 'fallback', sources: ['fallback'], fallback: true }];
  };

  const collected: ProxyCandidate[] = cfg.proxies.map((url) => ({
    url,
    source: 'config',
    apiStatus: 'ok',
  }));
  if (collected.length > 0)
    logger.info(`[github-proxy] config: ${collected.length} 个候选`);

  try {
    const settled = await Promise.allSettled(
      jsonSources.map(async (s) => {
        const hit = cacheHit(s);
        if (hit) return { items: hit.items, hit };
        const items = await fetchJsonSource(s, { fetchImpl });
        cacheStore(s, items);
        return { items, hit: null };
      })
    );
    settled.forEach((r, i) => {
      const name = jsonSources[i]!.name;
      if (r.status === 'fulfilled') {
        const suffix = r.value.hit ? `（${cacheLabel(r.value.hit)}）` : '';
        logger.info(
          `[github-proxy] ${name}: ${r.value.items.length} 个候选${suffix}`
        );
        collected.push(...r.value.items);
      } else {
        logger.warn(`[github-proxy] ${(r.reason as Error).message}`);
      }
    });

    for (const src of tsSources) {
      const hit = cacheHit(src);
      if (hit) {
        logger.info(
          `[github-proxy] ${src.name}: ${hit.items.length} 个候选（${cacheLabel(hit)}）`
        );
        collected.push(...hit.items);
        continue;
      }

      try {
        const fallbackProxies = mergeCandidates(collected)
          .filter((c) => c.apiStatus !== 'failed')
          .sort(
            (a, b) => (a.apiLatency ?? Infinity) - (b.apiLatency ?? Infinity)
          )
          .slice(0, 5)
          .map((c) => c.url);
        const items = await fetchTsArraySource(src, {
          fetchImpl,
          fallbackProxies,
        });
        cacheStore(src, items);
        logger.info(`[github-proxy] ${src.name}: ${items.length} 个候选`);
        collected.push(...items);
      } catch (e) {
        logger.warn(`[github-proxy] ${describeError(e)}`);
      }
    }

    const merged = mergeCandidates(collected);
    const candidates = skipApiFailed
      ? merged.filter((c) => c.apiStatus !== 'failed')
      : merged;
    logger.info(
      `[github-proxy] 合并去重后 ${merged.length} 个，` +
        `${skipApiFailed ? `跳过 API 标记失败的后剩 ${candidates.length} 个，` : ''}进入增量测速`
    );
    if (candidates.length === 0) return fallbackList('没有可用候选');

    const latencyKey = latencyKeyOf(candidates, cfg.latencyTest);
    const latencyLabel = (hit: LatencyHit): string =>
      `缓存，${Math.round(hit.ageMs / 1000)}s 前`;
    const cachedLatency =
      cache?.getLatency(latencyKey, now(), cfg.updateInterval) ?? null;

    // latency 缓存命中：整轮排序直接复用，不发任何测速请求。
    // 仍要刷新代理状态的 lastSeen，避免 TTL 内被误判为 GONE。
    if (cachedLatency && !options.force) {
      logger.info(
        `[github-proxy] 测速${latencyLabel(cachedLatency)}；可用 ${cachedLatency.proxies.length}/${candidates.length}`
      );
      if (cache) touchStates(cache, candidates, toSeconds(now()));
      return cachedLatency.proxies.length > 0
        ? cachedLatency.proxies
        : fallbackList(`缓存测速结果为空（${latencyLabel(cachedLatency)}）`);
    }

    const ranked = await singleFlight(
      `github-proxy-latency:${flightFetchId}:${latencyKey}`,
      async () => {
        const fresh = options.force
          ? null
          : (cache?.getLatency(latencyKey, now(), cfg.updateInterval) ?? null);
        if (fresh) {
          logger.info(
            `[github-proxy] 测速${latencyLabel(fresh)}；可用 ${fresh.proxies.length}/${candidates.length}`
          );
          if (cache) touchStates(cache, candidates, toSeconds(now()));
          return fresh.proxies.length > 0
            ? fresh.proxies
            : fallbackList(`缓存测速结果为空（${latencyLabel(fresh)}）`);
        }

        const measured = await runIncrementalRound({
          cfg,
          cache,
          candidates,
          now,
          random,
          force: Boolean(options.force),
          fetchImpl,
        });
        cache?.setLatency(latencyKey, measured, now());
        logger.info(
          `[github-proxy] 可用 ${measured.length}/${candidates.length}`
        );
        return measured.length > 0 ? measured : fallbackList('本轮测速全部失败');
      }
    );
    return ranked;
  } finally {
    await flushCache();
  }
}

/** 每轮刷新候选的 sources 与 lastSeen；新出现的代理建立初始状态。 */
function touchStates(
  cache: GithubProxyCache,
  candidates: readonly MergedCandidate[],
  nowSec: number
): void {
  for (const candidate of candidates) {
    const existing = cache.getProxyState(candidate.url);
    cache.setProxyState(
      existing
        ? touchProxyState(existing, candidate, nowSec)
        : newProxyState(candidate, nowSec)
    );
  }
}

interface RoundOptions {
  cfg: Awaited<ReturnType<typeof loadGithubProxyConfig>>;
  cache: GithubProxyCache | null;
  candidates: readonly MergedCandidate[];
  now: () => number;
  random: () => number;
  force: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * 一轮增量测速：
 * 到期代理 + 未到期抽样 + 金丝雀 → 本机实测 → 写回状态 → 按 score 排序输出。
 * 没有持久缓存（updateInterval: 0）时退化为全量测速。
 */
async function runIncrementalRound(
  options: RoundOptions
): Promise<RankedProxy[]> {
  const { cfg, cache, candidates, now, random, force, fetchImpl } = options;
  const nowSec = toSeconds(now());
  const scoreContext = {
    now: nowSec,
    resultTtlHours: cfg.scheduler.resultTtlHours,
  };

  // 无缓存：全量测速，按本轮实测延迟排序（保持旧行为）。
  if (!cache) {
    const results = await measureAll(candidates, cfg, now(), fetchImpl);
    const ranked: RankedProxy[] = [];
    for (const { url, result } of results) {
      if (!result.ok) continue;
      const candidate = candidates.find((c) => c.url === url);
      ranked.push({
        url,
        latency: result.ms,
        source: candidate?.sources[0] ?? '',
        sources: [...(candidate?.sources ?? [])],
      });
    }
    return ranked.sort(
      (a, b) => a.latency - b.latency || a.url.localeCompare(b.url)
    );
  }

  touchStates(cache, candidates, nowSec);

  const meta = cache.getMeta();
  const autoFull =
    nowSec - meta.lastFullAt >= cfg.scheduler.fullRunEveryHours * 3600;
  const full = force || autoFull;
  if (full) {
    cache.setMeta({ ...meta, lastFullAt: nowSec, scoreVersion: SCORE_VERSION });
  }

  const allStates = cache.allProxyStates();
  const known = new Map(allStates.map((state) => [state.url, state]));
  const inScope = candidates
    .map((c) => known.get(c.url))
    .filter((s): s is ProxyState => s !== undefined);

  const selection = selectDueItems(inScope, {
    now: nowSec,
    sampleRatio: cfg.scheduler.sampleRatio,
    full,
    random,
  });
  const canaries = pickProxyCanaries(
    inScope,
    cfg.guard.canaryCount,
    scoreContext
  );
  const canaryUrls = new Set(canaries.map((state) => state.url));

  const dueUrls = new Set<string>();
  for (const state of selection.due) dueUrls.add(state.url);
  for (const state of selection.sampled) dueUrls.add(state.url);
  // 金丝雀强制重测，用于判定本轮环境是否可信
  for (const url of canaryUrls) dueUrls.add(url);

  logger.info(
    `[github-proxy] 增量：到期 ${selection.due.length}，抽样 ${selection.sampled.length}，` +
      `金丝雀 ${canaryUrls.size}，本轮测 ${dueUrls.size}/${inScope.length}` +
      `${full ? '（全量校准）' : ''}`
  );

  const toMeasure = candidates.filter((c) => dueUrls.has(c.url));
  const results = await measureAll(toMeasure, cfg, now(), fetchImpl);

  // 金丝雀判定：失败率超阈值说明本轮环境异常，丢弃所有失败记录。
  const canaryResults = results.filter((r) => canaryUrls.has(r.url));
  const canaryTotal = canaryResults.length;
  const canaryFailed = canaryResults.filter((r) => !r.result.ok).length;
  const environmentOk =
    canaryTotal === 0 || canaryFailed / canaryTotal <= cfg.guard.canaryFailThreshold;
  if (!environmentOk) {
    logger.warn(
      `[github-proxy] 金丝雀失败率 ${((canaryFailed / canaryTotal) * 100).toFixed(1)}%，` +
        '丢弃本轮失败记录'
    );
  }

  // HOT 代理首次失败时二次确认
  const retryResults = new Map<string, Measured>();
  if (environmentOk && cfg.guard.retryTimeoutMs > 0) {
    const hotFailed = results.filter((r) => {
      if (r.result.ok) return false;
      const state = known.get(r.url);
      return (
        state !== undefined &&
        state.failStreak === 0 &&
        state.testCnt > 0 &&
        state.okCnt / state.testCnt >= 0.8
      );
    });
    if (hotFailed.length > 0) {
      logger.info(`[github-proxy] ${hotFailed.length} 个稳定代理失败，二次确认`);
      const retried = await Promise.all(
        hotFailed.map(async (r) => ({
          url: r.url,
          result: await measureProxy(r.url, {
            ...cfg.latencyTest,
            timeout: cfg.guard.retryTimeoutMs,
            time: now(),
            fetchImpl,
          }),
        }))
      );
      for (const r of retried) retryResults.set(r.url, r);
    }
  }

  for (const { url, result } of results) {
    const state = cache.getProxyState(url);
    if (!state) continue;
    const final = retryResults.get(url) ?? { url, result };

    if (final.result.ok) {
      cache.setProxyState(
        applyProxySuccess(state, final.result.ms, nowSec, random)
      );
    } else if (environmentOk) {
      cache.setProxyState(
        applyProxyFailure(state, final.result.error, nowSec, random)
      );
    }
    // 环境异常时失败记录不落盘，只保留成功结果。
  }

  // GONE 清理
  const gone = selectGoneProxies(
    cache.allProxyStates(),
    nowSec,
    cfg.scheduler.goneAfterDays
  );
  if (gone.length > 0) {
    cache.deleteProxyStates(gone);
    logger.info(`[github-proxy] 清理 ${gone.length} 个长期未出现的代理`);
  }

  return rankProxyStates(cache.allProxyStates(), scoreContext);
}

/** 并发本机测速；同一轮共用一个 t 时间片。 */
async function measureAll(
  candidates: readonly MergedCandidate[],
  cfg: RoundOptions['cfg'],
  time: number,
  fetchImpl?: typeof fetch
): Promise<Measured[]> {
  const { pool } = await import('../../utils/pool');
  return pool(candidates, cfg.latencyTest.concurrency, async (candidate) => ({
    url: candidate.url,
    result: await measureProxy(candidate.url, {
      ...cfg.latencyTest,
      time,
      fetchImpl,
    }),
  }));
}
