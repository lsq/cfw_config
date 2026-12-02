import { applyProxy } from '../../utils/github';
import { describeError, fetchText } from '../../utils/fetch';
import { pool } from '../../utils/pool';
import type { MergedCandidate, RankedProxy } from './types';

export interface LatencyOptions {
  target: string;
  /** 响应体必须包含的字符串；空串不检查 */
  expect?: string;
  timeout: number;
  concurrency: number;
  /** 本轮测速使用的时间片；不传时由 measureProxy 取当前时间 */
  time?: number;
  fetchImpl?: typeof fetch;
}

export type MeasureResult = { ok: true; ms: number } | { ok: false; error: string };

/** 给 target 追加缓存刷新参数，已有 t 覆盖，其他 query/hash 保留。 */
export function withTimeParam(target: string, time: number): string {
  try {
    const url = new URL(target);
    url.searchParams.set('t', String(time));
    return url.toString();
  } catch {
    const separator = target.includes('?') ? '&' : '?';
    return `${target}${separator}t=${encodeURIComponent(String(time))}`;
  }
}

/** 通过代理请求 target，要求 200 且内容符合预期。 */
export async function measureProxy(proxyUrl: string, opts: LatencyOptions): Promise<MeasureResult> {
  try {
    const target = withTimeParam(opts.target, opts.time ?? Date.now());
    const res = await fetchText(applyProxy(proxyUrl, target), {
      timeout: opts.timeout,
      fetchImpl: opts.fetchImpl,
    });
    if (res.status !== 200) return { ok: false, error: `HTTP ${res.status}` };
    if (opts.expect && !res.text.includes(opts.expect)) return { ok: false, error: '内容不符合预期' };
    return { ok: true, ms: res.ms };
  } catch (e) {
    return { ok: false, error: describeError(e) };
  }
}

/** 本机实测，剔除失败项，按延迟升序（同延迟按 URL 排序保证稳定）。 */
export async function rankByLatency(
  candidates: readonly MergedCandidate[],
  opts: LatencyOptions,
): Promise<RankedProxy[]> {
  const time = opts.time ?? Date.now();
  const results = await pool(candidates, opts.concurrency, async (c) => ({
    c,
    r: await measureProxy(c.url, { ...opts, time }),
  }));

  const ranked: RankedProxy[] = [];
  for (const { c, r } of results) {
    if (!r.ok) continue;
    ranked.push({ url: c.url, latency: r.ms, source: c.sources[0] ?? '', sources: c.sources });
  }
  return ranked.sort((a, b) => a.latency - b.latency || a.url.localeCompare(b.url));
}
