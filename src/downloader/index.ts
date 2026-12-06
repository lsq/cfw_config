import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config/schema';
import {
  getRankedGithubProxies,
  type RankedProxy,
} from '../middleware/github-proxy';
import { applyProxy, resolveSource } from '../utils/github';
import { describeError, fetchText } from '../utils/fetch';
import { logger } from '../utils/logger';
import { pool } from '../utils/pool';
import { planDownloads } from './filename';

export interface DownloadOptions {
  /** 直接提供已排序的代理，跳过中间件（测试或复用时用） */
  proxies?: RankedProxy[];
  skipApiFailed?: boolean;
  /** 每个 GitHub 文件最多尝试多少个代理，默认 8 */
  maxProxyAttempts?: number;
  /** 并发下载数，默认 4 */
  concurrency?: number;
  /** 覆盖 config.downloadUpdateInterval；0 表示不使用文件缓存 */
  updateInterval?: number;
  timeout?: number;
  fetchImpl?: typeof fetch;
}

export interface DownloadResult {
  provider: string;
  url: string;
  fileName: string;
  path: string;
  ok: boolean;
  /** 实际成功的途径：代理前缀 / 'direct' / 'original' / 'cache' */
  via?: string;
  error?: string;
}

function looksLikeHtml(text: string): boolean {
  return /^\s*<(?:!doctype|html)/i.test(text);
}

async function cachedAgeMs(
  file: string,
  interval: number
): Promise<number | null> {
  if (interval <= 0) return null;
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size === 0) return null;
    const rawAgeMs = Date.now() - info.mtimeMs;
    // Windows 文件时间精度可能让刚写入的文件 mtime 略大于 Date.now()。
    const ageMs = rawAgeMs < 0 && rawAgeMs > -5000 ? 0 : rawAgeMs;
    if (ageMs < 0 || ageMs >= interval) return null;
    return ageMs;
  } catch {
    return null;
  }
}

export async function downloadProviders(
  config: Config,
  options: DownloadOptions = {}
): Promise<DownloadResult[]> {
  const plan = planDownloads(config.providers);
  await mkdir(config.downloadDir, { recursive: true });

  const maxAttempts = options.maxProxyAttempts ?? 8;
  const timeout = options.timeout ?? 20_000;
  const updateInterval =
    options.updateInterval ?? config.downloadUpdateInterval;

  // 先判定文件缓存，再决定是否需要代理测速：
  // 全部命中缓存时直接跳过 getRankedGithubProxies()，不付测速成本。
  const freshness = await Promise.all(
    plan.map((item) =>
      cachedAgeMs(path.join(config.downloadDir, item.fileName), updateInterval)
    )
  );
  const needDownload = plan.filter((_, i) => freshness[i] === null);
  const needProxy =
    needDownload.length > 0 &&
    needDownload.some((it) => resolveSource(it.url).kind === 'github');

  let proxies = options.proxies;
  if (!proxies && needProxy) {
    try {
      proxies = await getRankedGithubProxies(config.githubProxyConfig, {
        skipApiFailed: options.skipApiFailed,
        fetchImpl: options.fetchImpl,
      });
    } catch (e) {
      logger.warn(
        `[download] 获取 GitHub 代理失败，GitHub 地址将直连: ${describeError(e)}`
      );
    }
  } else if (!proxies && !needProxy) {
    logger.info(
      plan.length > 0
        ? '[download] 所有文件命中缓存，跳过 GitHub 代理测速'
        : '[download] 没有需要下载的 provider，跳过 GitHub 代理测速'
    );
  }
  const proxyList: RankedProxy[] = proxies ?? [];

  const results = await pool(
    plan,
    options.concurrency ?? 4,
    async (item, index): Promise<DownloadResult> => {
      const dest = path.join(config.downloadDir, item.fileName);
      const src = resolveSource(item.url);
      const ageMs = freshness[index] ?? null;
      if (ageMs !== null) {
        logger.info(
          `[download] ${item.fileName} ← cache（${Math.round(ageMs / 1000)}s 前）`
        );
        return {
          provider: item.provider,
          url: item.url,
          fileName: item.fileName,
          path: dest,
          ok: true,
          via: 'cache',
        };
      }

      // 尝试顺序：GitHub → 代理（按延迟）→ 直连 → 配置里写的原始地址；其他域名 → 直连
      const attempts: { url: string; via: string }[] = [];
      if (src.kind === 'github') {
        for (const p of proxyList.slice(0, maxAttempts))
          attempts.push({ url: applyProxy(p.url, src.url), via: p.url });
        attempts.push({ url: src.url, via: 'direct' });
        if (item.url !== src.url)
          attempts.push({ url: item.url, via: 'original' });
      } else {
        attempts.push({ url: item.url, via: 'direct' });
      }

      let lastError = '';
      for (const a of attempts) {
        try {
          const res = await fetchText(a.url, {
            timeout,
            fetchImpl: options.fetchImpl,
          });
          if (!res.ok) {
            lastError = `HTTP ${res.status} (${a.via})`;
            continue;
          }
          if (!res.text.trim() || looksLikeHtml(res.text)) {
            lastError = `内容为空或是 HTML 页面 (${a.via})`;
            continue;
          }
          await writeFile(dest, res.text, 'utf8');
          logger.info(`[download] ${item.fileName} ← ${a.via}`);
          return {
            provider: item.provider,
            url: item.url,
            fileName: item.fileName,
            path: dest,
            ok: true,
            via: a.via,
          };
        } catch (e) {
          lastError = `${describeError(e)} (${a.via})`;
        }
      }
      logger.warn(`[download] 失败 ${item.url}: ${lastError}`);
      return {
        provider: item.provider,
        url: item.url,
        fileName: item.fileName,
        path: dest,
        ok: false,
        error: lastError,
      };
    }
  );

  const ok = results.filter((r) => r.ok).length;
  const cached = results.filter((r) => r.via === 'cache').length;
  logger.info(
    `[download] 完成：成功 ${ok}（缓存 ${cached}），失败 ${results.length - ok}`
  );
  return results;
}
