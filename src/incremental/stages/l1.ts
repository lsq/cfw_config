import type { ClashProxy } from '../../types';
import { tcpConnect } from '../../tester/tcp';
import { pool } from '../../utils/pool';
import type { L1Item, L1Outcome, L1Result } from '../types';

const UDP_TYPES = new Set(['hysteria', 'hysteria2', 'tuic', 'wireguard']);

export type ConnectFn = (
  host: string,
  port: number,
  timeout: number,
  signal?: AbortSignal
) => Promise<number>;

export interface L1Options {
  timeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
  connect?: ConnectFn;
}

export function isUdpType(type: unknown): boolean {
  return UDP_TYPES.has(String(type ?? '').toLowerCase());
}

function abortError(): Error {
  const error = new Error('测速任务已取消');
  error.name = 'AbortError';
  return error;
}

/**
 * L1 TCP 预筛：
 * - UDP 协议不探测，直接进入 L2。
 * - 每个 TCP 节点独立探测，不再用同 server 的代表端口推断其他端口。
 */
export async function l1Filter(
  items: readonly L1Item[],
  options: L1Options = {}
): Promise<L1Result> {
  if (options.signal?.aborted) throw abortError();
  const timeoutMs = options.timeoutMs ?? 1500;
  const concurrency = options.concurrency ?? 800;
  const connect = options.connect ?? tcpConnect;
  const outcomes: L1Outcome[] = [];
  const nextFps = new Set<string>();

  const udp = items.filter((item) => isUdpType(item.proxy.type));
  const tcp = items.filter((item) => !isUdpType(item.proxy.type));
  for (const item of udp) {
    outcomes.push({
      fp: item.fp,
      ok: true,
      skipped: true,
      error: 'UDP 协议跳过 L1',
    });
    nextFps.add(item.fp);
  }

  await pool(tcp, concurrency, async (item) => {
    if (options.signal?.aborted) throw abortError();
    try {
      const latency = await connect(
        String(item.proxy.server),
        Number(item.proxy.port),
        timeoutMs,
        options.signal
      );
      outcomes.push({ fp: item.fp, ok: true, latency });
      nextFps.add(item.fp);
    } catch (error) {
      const message = (error as Error).message;
      outcomes.push({ fp: item.fp, ok: false, error: message });
    }
  });

  const next = items.filter((item) => nextFps.has(item.fp));
  return { next, outcomes };
}
