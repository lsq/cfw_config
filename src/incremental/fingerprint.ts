import { createHash } from 'node:crypto';
import type { ClashProxy } from '../types';

const IGNORE = new Set(['name', 'udp', 'tfo', 'mptcp', 'ip-version']);

/** 稳定序列化：对象 key 递归排序，数组保持原顺序。 */
export function stableStringify(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

/**
 * 增量缓存指纹。name 等不影响可用性的字段不参与；
 * 认证字段、传输参数、TLS 参数等全部参与，避免不同节点共用缓存。
 */
export function fingerprint(proxy: ClashProxy): string {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(proxy)) {
    if (!IGNORE.has(key)) normalized[key] = value;
  }
  normalized.server = String(proxy.server ?? '').toLowerCase();
  normalized.port = Number(proxy.port ?? 0);
  return createHash('sha1').update(stableStringify(normalized)).digest('hex');
}
