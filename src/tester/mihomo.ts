import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dump } from 'js-yaml';
import type { ClashProxy } from '../types';
import { describeError } from '../utils/fetch';
import { logger } from '../utils/logger';
import { pool } from '../utils/pool';
import type { TestResult } from './types';

export interface MihomoOptions {
  mihomoPath: string;
  url: string;
  timeout: number;
  concurrency: number;
  signal?: AbortSignal;
}

export interface MihomoDeps {
  /** 测试注入；默认 node:child_process.spawn */
  spawn?: typeof spawn;
  /** 测试注入；默认 node:child_process.spawnSync */
  spawnSync?: typeof spawnSync;
  /** 测试注入；默认全局 fetch */
  fetchImpl?: typeof fetch;
  /** 启动等待上限，默认 15000ms */
  startTimeoutMs?: number;
  /** /version 轮询间隔，默认 200ms */
  startPollMs?: number;
}

const START_TIMEOUT = 15_000;
/** mihomo 因个别节点配置非法而启动失败时，最多剔除多少次后重试 */
const MAX_INVALID_RETRIES = 50;

/** 临时测速配置中除 controller 和 proxies 外的固定项。 */
export const MIHOMO_TEST_CONFIG = {
  'allow-lan': false,
  mode: 'rule',
  'log-level': 'error',
  // 同时支持 IPv6 字面量地址和仅解析出 AAAA 的域名。
  ipv6: true,
} as const;

export function isMihomoAvailable(
  mihomoPath: string,
  deps: Pick<MihomoDeps, 'spawnSync'> = {}
): boolean {
  const run = deps.spawnSync ?? spawnSync;
  const r = run(mihomoPath, ['-v'], { timeout: 5000, stdio: 'ignore' });
  return !r.error && r.status === 0;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type StartResult =
  { ok: true; child: ChildProcess } | { ok: false; output: string };

function startMihomo(
  bin: string,
  dir: string,
  cfgFile: string,
  port: number,
  secret: string,
  deps: MihomoDeps,
  signal?: AbortSignal
): Promise<StartResult> {
  return new Promise((resolve) => {
    const spawnImpl = deps.spawn ?? spawn;
    const fetchImpl = deps.fetchImpl ?? fetch;
    const startTimeout = deps.startTimeoutMs ?? START_TIMEOUT;
    const pollMs = deps.startPollMs ?? 200;
    const child = spawnImpl(bin, ['-d', dir, '-f', cfgFile], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;
    const finish = (r: StartResult) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const onAbort = () => {
      child.kill('SIGKILL');
      finish({ ok: false, output: '已取消' });
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    const onData = (b: Buffer) => {
      output = (output + b.toString()).slice(-20_000);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', () => finish({ ok: false, output }));
    child.once('error', (e) => finish({ ok: false, output: String(e) }));

    void (async () => {
      const deadline = Date.now() + startTimeout;
      while (!settled && Date.now() < deadline) {
        try {
          const res = await fetchImpl(`http://127.0.0.1:${port}/version`, {
            headers: { authorization: `Bearer ${secret}` },
            signal: AbortSignal.timeout(1000),
          });
          if (res.ok) return finish({ ok: true, child });
        } catch {
          /* 还没起来 */
        }
        await sleep(pollMs);
      }
      if (!settled) {
        child.kill('SIGKILL');
        finish({
          ok: false,
          output: `${output}\n(等待 external-controller 超时)`,
        });
      }
    })();
  });
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  child.kill('SIGTERM');
  const killer = setTimeout(() => child.kill('SIGKILL'), 2000);
  await Promise.race([exited, sleep(3000)]);
  clearTimeout(killer);
}

/**
 * 用 mihomo 内核测试：生成临时配置（节点改名为 p0、p1…，规避特殊字符），启动内核，
 * 并发调用 /proxies/{name}/delay，结束后关闭进程并清理临时目录。
 * 返回数组与入参 proxies 一一对应。
 */
export async function testWithMihomo(
  proxies: readonly ClashProxy[],
  opts: MihomoOptions,
  deps: MihomoDeps = {}
): Promise<TestResult[]> {
  if (opts.signal?.aborted) {
    const error = new Error('测速任务已取消');
    error.name = 'AbortError';
    throw error;
  }
  const results = new Array<TestResult>(proxies.length);
  let active = proxies.map((p, i) => ({ p, i }));
  if (active.length === 0) return [];
  const fetchImpl = deps.fetchImpl ?? fetch;

  const dir = await mkdtemp(path.join(tmpdir(), 'clash-agg-'));
  let child: ChildProcess | undefined;
  const killOnExit = () => child?.kill('SIGKILL');
  process.once('exit', killOnExit);

  try {
    const port = await getFreePort();
    const secret = randomBytes(8).toString('hex');
    const cfgFile = path.join(dir, 'config.yaml');

    for (let attempt = 0; ; attempt++) {
      if (active.length === 0) return results;
      const cfg = {
        'external-controller': `127.0.0.1:${port}`,
        secret,
        ...MIHOMO_TEST_CONFIG,
        proxies: active.map(({ p }, n) => ({ ...p, name: `p${n}` })),
        rules: ['MATCH,DIRECT'],
      };
      await writeFile(
        cfgFile,
        dump(cfg, { noRefs: true, lineWidth: -1 }),
        'utf8'
      );

      const started = await startMihomo(
        opts.mihomoPath,
        dir,
        cfgFile,
        port,
        secret,
        deps,
        opts.signal
      );
      if (started.ok) {
        child = started.child;
        break;
      }

      if (opts.signal?.aborted) {
        const error = new Error('测速任务已取消');
        error.name = 'AbortError';
        throw error;
      }

      // mihomo 对非法节点报 "proxy N: ..."（N 是 proxies 列表下标）。剔除该节点后重试。
      const m = /proxy (\d+):/.exec(started.output);
      const idx = m ? Number(m[1]) : -1;
      if (attempt < MAX_INVALID_RETRIES && idx >= 0 && idx < active.length) {
        const bad = active[idx]!;
        results[bad.i] = { ok: false, error: 'mihomo 不接受此节点配置' };
        active = active.filter((_, k) => k !== idx);
        logger.debug(`[test] 剔除非法节点 ${bad.p.name}`);
        continue;
      }
      throw new Error(
        `mihomo 启动失败:\n${started.output.trim().split('\n').slice(-8).join('\n')}`
      );
    }

    const auth = { authorization: `Bearer ${secret}` };
    await pool(active, opts.concurrency, async ({ i }, n) => {
      const q = new URLSearchParams({
        url: opts.url,
        timeout: String(opts.timeout),
      });
      try {
        const res = await fetchImpl(
          `http://127.0.0.1:${port}/proxies/p${n}/delay?${q}`,
          {
            headers: auth,
            signal: opts.signal
              ? AbortSignal.any([
                  opts.signal,
                  AbortSignal.timeout(opts.timeout + 3000),
                ])
              : AbortSignal.timeout(opts.timeout + 3000),
          }
        );
        const body = (await res.json().catch(() => ({}))) as {
          delay?: number;
          message?: string;
        };
        results[i] =
          res.ok && typeof body.delay === 'number' && body.delay > 0
            ? { ok: true, latency: body.delay }
            : { ok: false, error: body.message ?? `HTTP ${res.status}` };
      } catch (e) {
        results[i] = { ok: false, error: describeError(e) };
      }
    });
    if (opts.signal?.aborted) {
      const error = new Error('测速任务已取消');
      error.name = 'AbortError';
      throw error;
    }
    return results;
  } finally {
    process.removeListener('exit', killOnExit);
    if (child) await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  }
}
