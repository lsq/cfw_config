import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config/schema';
import { writeProxyFile } from '../src/output';
import { testProxies } from '../src/tester';
import { testWithMihomo, type MihomoDeps } from '../src/tester/mihomo';
import type { ClashProxy } from '../src/types';

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  kill = vi.fn((signal?: NodeJS.Signals) => {
    this.signalCode = signal ?? 'SIGTERM';
    this.emit('exit', null, this.signalCode);
    return true;
  });
}

const dirs: string[] = [];

function asChild(child: FakeChild): ChildProcess {
  return child as unknown as ChildProcess;
}

function proxy(name: string, port: number): ClashProxy {
  return { name, type: 'ss', server: '127.0.0.1', port, password: 'p' };
}

const opts = {
  mihomoPath: 'fake-mihomo',
  url: 'https://test.example/204',
  timeout: 50,
  concurrency: 1,
};

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('testWithMihomo', () => {
  it('启用 IPv6，并把 IPv4/IPv6 节点放在同一个内核中用同一批配置测速', async () => {
    let captured:
      | {
          ipv6?: boolean;
          proxies?: Array<{ server?: unknown }>;
        }
      | undefined;
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      captured = load(readFileSync(cfgFile, 'utf8')) as typeof captured;
      return asChild(new FakeChild());
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: 200 });
      }
      return new Response(JSON.stringify({ delay: 10 }), { status: 200 });
    });

    const ipv4 = proxy('v4', 1001);
    const ipv6: ClashProxy = {
      ...proxy('v6', 1002),
      server: '2001:db8::1',
    };
    const results = await testWithMihomo([ipv4, ipv6], opts, {
      spawn,
      fetchImpl,
      startTimeoutMs: 200,
      startPollMs: 5,
    });

    expect(captured?.ipv6).toBe(true);
    expect(captured?.proxies?.map((item) => item.server)).toEqual([
      '127.0.0.1',
      '2001:db8::1',
    ]);
    expect(results).toEqual([
      { ok: true, latency: 10 },
      { ok: true, latency: 10 },
    ]);
  });

  it('启动失败时抛错并清理临时目录', async () => {
    let runDir = '';
    const child = new FakeChild();
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      runDir = args[args.indexOf('-d') + 1]!;
      process.nextTick(() => {
        child.stdout.emit('data', Buffer.from('fatal: bad config'));
        child.exitCode = 1;
        child.emit('exit', 1, null);
      });
      return asChild(child);
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 }));

    await expect(
      testWithMihomo([proxy('a', 1001)], opts, {
        spawn,
        fetchImpl,
        startTimeoutMs: 200,
        startPollMs: 5,
      })
    ).rejects.toThrow(/mihomo 启动失败/);

    expect(spawn).toHaveBeenCalledTimes(1);
    await expect(stat(runDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('按 proxy N 剔除非法节点后重试', async () => {
    const proxyCounts: number[] = [];
    let attempt = 0;
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      const cfg = load(readFileSync(cfgFile, 'utf8')) as {
        proxies: unknown[];
      };
      proxyCounts.push(cfg.proxies.length);
      attempt += 1;

      const child = new FakeChild();
      if (attempt === 1) {
        process.nextTick(() => {
          child.stdout.emit('data', Buffer.from('proxy 1: invalid config'));
          child.exitCode = 1;
          child.emit('exit', 1, null);
        });
      }
      return asChild(child);
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: attempt >= 2 ? 200 : 503 });
      }
      if (url.includes('/delay')) {
        return new Response(JSON.stringify({ delay: 10 }), { status: 200 });
      }
      return new Response('', { status: 404 });
    });

    const results = await testWithMihomo(
      [proxy('a', 1001), proxy('b', 1002), proxy('c', 1003)],
      opts,
      {
        spawn,
        fetchImpl,
        startTimeoutMs: 500,
        startPollMs: 5,
      }
    );

    expect(proxyCounts).toEqual([3, 2]);
    expect(results[0]).toEqual({ ok: true, latency: 10 });
    expect(results[1]).toEqual({
      ok: false,
      error: 'mihomo 不接受此节点配置',
    });
    expect(results[2]).toEqual({ ok: true, latency: 10 });
  });

  it('启动超时会 SIGKILL 并清理临时目录', async () => {
    let runDir = '';
    const child = new FakeChild();
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      runDir = args[args.indexOf('-d') + 1]!;
      return asChild(child);
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 }));

    await expect(
      testWithMihomo([proxy('a', 1001)], opts, {
        spawn,
        fetchImpl,
        startTimeoutMs: 30,
        startPollMs: 5,
      })
    ).rejects.toThrow(/mihomo 启动失败/);

    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    await expect(stat(runDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('testProxies mihomo fallback', () => {
  it('mihomo 启动失败时只对未命中文件降级 TCP', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tester-fallback-'));
    dirs.push(dir);
    const config: Config = {
      githubProxyConfig: path.join(dir, 'githubProxy.yaml'),
      downloadDir: path.join(dir, 'downloads'),
      outputDir: path.join(dir, 'outputs'),
      downloadUpdateInterval: 0,
      updateInterval: 0,
      providers: [
        {
          name: 'p',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/a.yaml'],
        },
      ],
      sources: {},
      group: { by: 'provider' },
      test: {
        engine: 'mihomo',
        mihomoPath: 'fake-mihomo',
        mihomoPaths: {
          windows: ['fake-mihomo'],
          linux: ['fake-mihomo'],
        },
        url: 'https://test.example/204',
        timeout: 50,
        concurrency: 1,
        cacheFingerprint: true,
      },
    };
    const nodpDir = path.join(config.outputDir, 'nodp');
    await mkdir(nodpDir, { recursive: true });
    await writeProxyFile(path.join(nodpDir, 'a_nodp.yaml'), [proxy('a', 1001)]);

    const child = new FakeChild();
    const spawn = vi.fn((_bin: string, _args: readonly string[]) => {
      process.nextTick(() => {
        child.stdout.emit('data', Buffer.from('fatal: bad config'));
        child.exitCode = 1;
        child.emit('exit', 1, null);
      });
      return asChild(child);
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const spawnSync = vi.fn(() => ({ status: 0 })) as unknown as NonNullable<
      MihomoDeps['spawnSync']
    >;
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 }));
    const tcpTest = vi.fn(async (proxies: readonly ClashProxy[]) =>
      proxies.map(() => ({ ok: true, latency: 7 }))
    );

    const summary = await testProxies(config, {
      mihomoDeps: {
        spawn,
        spawnSync,
        fetchImpl,
        startTimeoutMs: 200,
        startPollMs: 5,
      },
      tcpTest,
    });

    expect(summary.engine).toBe('tcp');
    expect(summary.files[0]?.engine).toBe('tcp');
    expect(tcpTest).toHaveBeenCalledTimes(1);
    expect(tcpTest.mock.calls[0]?.[0]).toHaveLength(1);
  });
});
