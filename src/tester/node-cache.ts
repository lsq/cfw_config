import { createHash } from 'node:crypto';
import type { Config } from '../config/schema';
import { dedupeKey } from '../dedupe/key';
import type { ClashProxy } from '../types';
import type { Engine, TestResult } from './types';

export interface NodeTestCacheEntry {
  /** 测速完成时间 */
  at: number;
  /** 实际执行测速的引擎 */
  engine: Engine;
  ok: boolean;
  latency?: number;
  error?: string;
  skipped?: boolean;
}

function stableValue(value: unknown): string {
  if (value === undefined || value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableValue(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** 节点身份与 Stage 2 去重一致：type | server | port | 认证字段 | ws path。 */
export function nodeCacheKey(proxy: ClashProxy): string {
  return dedupeKey(proxy);
}

/** 只包含会改变单节点测速结果的配置；并发数、分组方式、mihomo 路径变化不应丢弃节点缓存。 */
export function nodeTestHash(
  test: Pick<Config['test'], 'url' | 'timeout'>
): string {
  return createHash('sha256')
    .update(
      stableValue({
        url: test.url,
        timeout: test.timeout,
      })
    )
    .digest('hex');
}

export function nodeCacheAge(
  entry: NodeTestCacheEntry,
  opts: { now: number; interval: number; engine: Engine }
): number | null {
  if (opts.interval <= 0) return null;
  if (entry.engine !== opts.engine) return null;
  const ageMs = opts.now - entry.at;
  if (ageMs < 0 || ageMs >= opts.interval) return null;
  return ageMs;
}

export function nodeResult(entry: NodeTestCacheEntry): TestResult {
  return {
    ok: entry.ok,
    ...(entry.latency !== undefined ? { latency: entry.latency } : {}),
    ...(entry.error !== undefined ? { error: entry.error } : {}),
    ...(entry.skipped !== undefined ? { skipped: entry.skipped } : {}),
  };
}

export function nodeEntry(
  at: number,
  engine: Engine,
  result: TestResult
): NodeTestCacheEntry {
  return {
    at,
    engine,
    ok: result.ok,
    ...(result.latency !== undefined ? { latency: result.latency } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.skipped !== undefined ? { skipped: result.skipped } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEngine(value: unknown): value is Engine {
  return value === 'mihomo' || value === 'tcp';
}

export function parseNodeTestCacheEntry(
  value: unknown
): NodeTestCacheEntry | null {
  if (!isRecord(value)) return null;
  const { at, engine, ok, latency, error, skipped } = value;
  if (
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    !isEngine(engine) ||
    typeof ok !== 'boolean' ||
    (latency !== undefined &&
      (typeof latency !== 'number' || !Number.isFinite(latency))) ||
    (error !== undefined && typeof error !== 'string') ||
    (skipped !== undefined && typeof skipped !== 'boolean')
  ) {
    return null;
  }
  return {
    at,
    engine,
    ok,
    ...(latency !== undefined ? { latency } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(skipped !== undefined ? { skipped } : {}),
  };
}
