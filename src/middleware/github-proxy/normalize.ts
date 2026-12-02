import type { MergedCandidate, ProxyCandidate } from './types';

/** 补 https://、去末尾 /、去 query/hash、域名小写。非法或非 http(s) 返回 null。 */
export function normalizeProxyUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const pathname = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host.toLowerCase()}${pathname}`;
}

/**
 * 规范化并按 URL 合并。
 * - sources：保留所有提供该 URL 的来源
 * - apiStatus：任一来源说 ok 则 ok；否则任一说 failed 则 failed；都没有则 undefined
 * - apiLatency：取最小值
 */
export function mergeCandidates(candidates: readonly ProxyCandidate[]): MergedCandidate[] {
  const map = new Map<string, MergedCandidate>();
  for (const c of candidates) {
    const url = normalizeProxyUrl(c.url);
    if (!url) continue;
    let m = map.get(url);
    if (!m) {
      m = { url, sources: [] };
      map.set(url, m);
    }
    if (!m.sources.includes(c.source)) m.sources.push(c.source);
    if (c.apiStatus === 'ok') m.apiStatus = 'ok';
    else if (c.apiStatus === 'failed' && m.apiStatus !== 'ok') m.apiStatus = 'failed';
    if (typeof c.apiLatency === 'number' && Number.isFinite(c.apiLatency)) {
      m.apiLatency = m.apiLatency === undefined ? c.apiLatency : Math.min(m.apiLatency, c.apiLatency);
    }
  }
  return [...map.values()];
}
