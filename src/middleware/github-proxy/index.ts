import { loadGithubProxyConfig } from '../../config/load';
import type {
  GithubProxySource,
  JsonSource,
  TsArraySource,
} from '../../config/schema';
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
import { rankByLatency } from './latency';
import { mergeCandidates, normalizeProxyUrl } from './normalize';
import type { ProxyCandidate, RankedProxy } from './types';

export type { RankedProxy, ProxyCandidate, MergedCandidate } from './types';

export interface GithubProxyOptions {
  /** 优先级最高；不传则用 githubProxy.yaml 里的值，再默认 true */
  skipApiFailed?: boolean;
  /** 测试时注入 */
  fetchImpl?: typeof fetch;
  /** 测试/长进程注入当前时间；默认 Date.now */
  now?: () => number;
  /** 缓存锁的调优参数，测试时可缩短等待；一般无需设置 */
  cacheOptions?: CacheOptions;
}

/**
 * 取得按本机延迟升序排列的 GitHub 代理前缀列表。
 * 1. 并发请求 json 源；2. 取 ts-array 源（直连失败则用前面得到的代理重试）；
 * 3. 规范化合并去重；4. 按 skipApiFailed 预过滤；5. 本机实测排序。
 */
export async function getRankedGithubProxies(
  configPath: string,
  options: GithubProxyOptions = {}
): Promise<RankedProxy[]> {
  const cfg = await loadGithubProxyConfig(configPath);
  const skipApiFailed = options.skipApiFailed ?? cfg.skipApiFailed;
  const { fetchImpl } = options;
  const now = options.now ?? Date.now;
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
   * 候选为空或本轮全部测速失败时的兜底项。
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
        `${skipApiFailed ? `跳过 API 标记失败的后剩 ${candidates.length} 个，` : ''}开始本机测速`
    );
    if (candidates.length === 0) return fallbackList('没有可用候选');

    const latencyKey = latencyKeyOf(candidates, cfg.latencyTest);
    const latencyLabel = (hit: LatencyHit): string =>
      `缓存，${Math.round(hit.ageMs / 1000)}s 前`;
    const cachedLatency =
      cache?.getLatency(latencyKey, now(), cfg.updateInterval) ?? null;

    if (cachedLatency) {
      logger.info(
        `[github-proxy] 测速${latencyLabel(cachedLatency)}；可用 ${cachedLatency.proxies.length}/${candidates.length}`
      );
      return cachedLatency.proxies.length > 0
        ? cachedLatency.proxies
        : fallbackList(`缓存测速结果为空（${latencyLabel(cachedLatency)}）`);
    }

    const ranked = await singleFlight(
      `github-proxy-latency:${flightFetchId}:${latencyKey}`,
      async () => {
        const fresh = cache?.getLatency(latencyKey, now(), cfg.updateInterval);
        if (fresh) {
          logger.info(
            `[github-proxy] 测速${latencyLabel(fresh)}；可用 ${fresh.proxies.length}/${candidates.length}`
          );
          return fresh.proxies.length > 0
            ? fresh.proxies
            : fallbackList(`缓存测速结果为空（${latencyLabel(fresh)}）`);
        }

        const measured = await rankByLatency(candidates, {
          ...cfg.latencyTest,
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
