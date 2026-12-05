import type { ClashProxy } from '../../types';
import { testWithMihomo, type MihomoDeps } from '../../tester/mihomo';
import { pool } from '../../utils/pool';
import type { L2Item, L2Outcome } from '../types';

export interface L2Options {
  mihomoPath: string;
  url: string;
  timeoutMs: number;
  concurrency: number;
  instances?: number;
  batchSize?: number;
  /** group delay 时是否把单批节点数限制到 concurrency；仅诊断时关闭。 */
  groupBatchCap?: boolean;
  groupDelay?: boolean;
  groupDelayTimeoutMs?: number;
  groupDelayFallback?: boolean;
  unifiedDelay?: boolean;
  logLevel?: string;
  dns?: Record<string, unknown>;
  signal?: AbortSignal;
  deps?: MihomoDeps;
}

export interface L2TestDeps {
  /** 测试注入：替换 testWithMihomo */
  test?: (
    proxies: readonly ClashProxy[],
    options: {
      mihomoPath: string;
      url: string;
      timeout: number;
      concurrency: number;
      signal?: AbortSignal;
      testConfig?: {
        dns?: Record<string, unknown>;
        unifiedDelay?: boolean;
        logLevel?: string;
        groupDelay?: boolean;
        groupDelayTimeoutMs?: number;
        groupDelayFallback?: boolean;
      };
    },
    deps?: MihomoDeps
  ) => Promise<
    Array<{ ok: boolean; latency?: number; error?: string; skipped?: boolean }>
  >;
}

/**
 * L2：按 batchSize 分批，最多同时启动 instances 个 mihomo 进程。
 * 每个 batch 内部复用 tester/mihomo 的非法节点剔除与清理逻辑。
 */
export async function l2Test(
  items: readonly L2Item[],
  options: L2Options,
  deps: L2TestDeps = {}
): Promise<L2Outcome[]> {
  if (items.length === 0) return [];
  const requestedBatchSize = Math.max(1, Math.floor(options.batchSize ?? 800));
  // group delay 没有 pool 层的 concurrency 控制；把单批节点数限制到
  // 与逐节点测速相同的并发上限，避免一次向 mihomo 塞入过多节点。
  const batchSize =
    options.groupDelay && options.groupBatchCap !== false
      ? Math.min(
          requestedBatchSize,
          Math.max(1, Math.floor(options.concurrency))
        )
      : requestedBatchSize;
  const instances = Math.max(1, Math.floor(options.instances ?? 1));
  const test = deps.test ?? testWithMihomo;
  const batches: L2Item[][] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }

  const tested = await pool(batches, instances, async (batch) => {
    const results = await test(
      batch.map((item) => item.proxy),
      {
        mihomoPath: options.mihomoPath,
        url: options.url,
        timeout: options.timeoutMs,
        concurrency: options.concurrency,
        signal: options.signal,
        testConfig: {
          ...(options.dns ? { dns: options.dns } : {}),
          ...(options.unifiedDelay !== undefined
            ? { unifiedDelay: options.unifiedDelay }
            : {}),
          ...(options.logLevel ? { logLevel: options.logLevel } : {}),
          ...(options.groupDelay !== undefined
            ? { groupDelay: options.groupDelay }
            : {}),
          ...(options.groupDelayTimeoutMs !== undefined
            ? { groupDelayTimeoutMs: options.groupDelayTimeoutMs }
            : {}),
          ...(options.groupDelayFallback !== undefined
            ? { groupDelayFallback: options.groupDelayFallback }
            : {}),
        },
      },
      options.deps
    );
    return batch.map((item, index) => ({
      fp: item.fp,
      result: results[index] ?? {
        ok: false,
        error: 'mihomo 未返回结果',
      },
    }));
  });

  return tested.flat().map(({ fp, result }) => ({
    fp,
    ok: result.ok,
    ...(result.latency !== undefined ? { latency: result.latency } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    ...(result.skipped !== undefined ? { skipped: result.skipped } : {}),
  }));
}
