import { describeError, fetchText } from '../../../utils/fetch';
import type { JsonSource } from '../../../config/schema';
import type { ProxyCandidate } from '../types';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 按 `a.b.0.c` 形式取值 */
export function getByPath(obj: unknown, pathStr: string): unknown {
  if (!pathStr) return obj;
  let cur: unknown = obj;
  for (const key of pathStr.split('.')) {
    if (Array.isArray(cur)) cur = cur[Number(key)];
    else if (isRecord(cur)) cur = cur[key];
    else return undefined;
  }
  return cur;
}

export function parseJsonSource(src: JsonSource, data: unknown): ProxyCandidate[] {
  const arr = getByPath(data, src.path);
  if (!Array.isArray(arr)) {
    throw new Error(`${src.name}: path "${src.path}" 取到的不是数组`);
  }
  const okSet = new Set(src.okValues.map((v) => String(v).toLowerCase()));
  const out: ProxyCandidate[] = [];

  for (const item of arr) {
    const url = typeof item === 'string' ? item : isRecord(item) ? item[src.urlField] : undefined;
    if (typeof url !== 'string' || !url.trim()) continue;

    const cand: ProxyCandidate = { url, source: src.name };
    if (isRecord(item)) {
      if (src.statusField && item[src.statusField] !== undefined) {
        cand.apiStatus = okSet.has(String(item[src.statusField]).toLowerCase()) ? 'ok' : 'failed';
      }
      const lat = item[src.latencyField];
      if (typeof lat === 'number' && Number.isFinite(lat)) cand.apiLatency = lat;
    }
    out.push(cand);
  }
  return out;
}

export async function fetchJsonSource(
  src: JsonSource,
  opts: { fetchImpl?: typeof fetch; timeout?: number } = {},
): Promise<ProxyCandidate[]> {
  let res;
  try {
    res = await fetchText(src.api, { timeout: opts.timeout ?? 15_000, fetchImpl: opts.fetchImpl });
  } catch (e) {
    throw new Error(`${src.name}: 请求失败 ${describeError(e)}`);
  }
  if (!res.ok) throw new Error(`${src.name}: HTTP ${res.status}`);
  let data: unknown;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error(`${src.name}: 响应不是合法 JSON`);
  }
  return parseJsonSource(src, data);
}
