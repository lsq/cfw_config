import net from 'node:net';
import type { ClashProxy } from '../types';
import { pool } from '../utils/pool';
import type { TestResult } from './types';

/** 基于 UDP/QUIC 的协议，TCP 探测没有意义 */
const UDP_TYPES = new Set(['hysteria', 'hysteria2', 'tuic', 'wireguard']);

export function tcpConnect(
  host: string,
  port: number,
  timeout: number,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const socket = net.connect({ host, port });
    const done = (err?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      if (err) reject(err);
      else resolve(Math.round(performance.now() - start));
    };
    const timer = setTimeout(() => done(new Error('timeout')), timeout);
    const onAbort = () => {
      const error = new Error('测速任务已取消');
      error.name = 'AbortError';
      done(error);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('connect', () => done());
    socket.once('error', (e) => done(e));
  });
}

/** 降级方案：只判断 server:port 的 TCP 是否可连，不代表代理本身可用。 */
export async function testWithTcp(
  proxies: readonly ClashProxy[],
  opts: { timeout: number; concurrency: number; signal?: AbortSignal }
): Promise<TestResult[]> {
  return pool(proxies, opts.concurrency, async (p): Promise<TestResult> => {
    if (opts.signal?.aborted) {
      const error = new Error('测速任务已取消');
      error.name = 'AbortError';
      throw error;
    }
    if (UDP_TYPES.has(String(p.type).toLowerCase())) {
      return { ok: false, skipped: true, error: `tcp 引擎无法测试 ${p.type}` };
    }
    try {
      return {
        ok: true,
        latency: await tcpConnect(
          String(p.server),
          Number(p.port),
          opts.timeout,
          opts.signal
        ),
      };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
}
