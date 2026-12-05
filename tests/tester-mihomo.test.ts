import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_INCREMENTAL, type Config } from '../src/config/schema';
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
  return {
    name,
    type: 'ss',
    server: '127.0.0.1',
    port,
    cipher: 'aes-128-gcm',
    password: 'p',
  };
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

  it('写内核配置前把 http-opts.path 规范化为数组', async () => {
    let captured: { proxies?: Array<Record<string, unknown>> } | undefined;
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

    await testWithMihomo(
      [
        {
          ...proxy('http-node', 1003),
          type: 'vless',
          network: 'http',
          'http-opts': { path: '/transport' },
        },
      ],
      opts,
      { spawn, fetchImpl, startTimeoutMs: 200, startPollMs: 5 }
    );

    expect(captured?.proxies?.[0]?.['http-opts']).toEqual({
      path: ['/transport'],
    });
  });

  it('优先使用 group delay，并写入专用 DNS、unified-delay 和 log-level', async () => {
    let captured:
      | {
          'unified-delay'?: boolean;
          'log-level'?: string;
          dns?: Record<string, unknown>;
          'proxy-groups'?: Array<{ proxies?: string[] }>;
          proxies?: Array<{ name?: string }>;
        }
      | undefined;
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      captured = load(readFileSync(cfgFile, 'utf8')) as typeof captured;
      return asChild(new FakeChild());
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: 200 });
      }
      if (url.includes('/group/')) {
        return new Response(JSON.stringify({ p0: 11, p1: 22 }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ delay: 99 }), { status: 200 });
    });

    const results = await testWithMihomo(
      [proxy('a', 1001), proxy('b', 1002)],
      {
        ...opts,
        testConfig: {
          groupDelay: true,
          unifiedDelay: true,
          logLevel: 'silent',
          dns: {
            enable: true,
            'proxy-server-nameserver': ['https://doh.pub/dns-query'],
          },
        },
      },
      { spawn, fetchImpl, startTimeoutMs: 200, startPollMs: 5 }
    );

    expect(captured?.['unified-delay']).toBe(true);
    expect(captured?.['log-level']).toBe('silent');
    expect(captured?.dns).toEqual({
      enable: true,
      'proxy-server-nameserver': ['https://doh.pub/dns-query'],
    });
    expect(captured?.['proxy-groups']?.[0]?.proxies).toEqual(['p0', 'p1']);
    expect(results).toEqual([
      { ok: true, latency: 11 },
      { ok: true, latency: 22 },
    ]);
    expect(calls.some((url) => url.includes('/group/'))).toBe(true);
    expect(calls.some((url) => url.includes('/proxies/'))).toBe(false);
  });

  it('group delay 请求失败时回退逐节点测速', async () => {
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      load(readFileSync(cfgFile, 'utf8'));
      return asChild(new FakeChild());
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: 200 });
      }
      if (url.includes('/group/')) {
        return new Response('not supported', { status: 500 });
      }
      return new Response(JSON.stringify({ delay: 17 }), { status: 200 });
    });

    const results = await testWithMihomo(
      [proxy('a', 1001), proxy('b', 1002)],
      { ...opts, testConfig: { groupDelay: true } },
      { spawn, fetchImpl, startTimeoutMs: 200, startPollMs: 5 }
    );

    expect(results).toEqual([
      { ok: true, latency: 17 },
      { ok: true, latency: 17 },
    ]);
    expect(calls.filter((url) => url.includes('/proxies/'))).toHaveLength(2);
  });

  it('group delay 全部超时时逐节点确认，避免整批误判', async () => {
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      load(readFileSync(cfgFile, 'utf8'));
      return asChild(new FakeChild());
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: 200 });
      }
      if (url.includes('/group/')) {
        return new Response('get delay: all proxies timeout', { status: 500 });
      }
      return new Response(JSON.stringify({ delay: 17 }), { status: 200 });
    });

    const results = await testWithMihomo(
      [proxy('a', 1001), proxy('b', 1002)],
      { ...opts, testConfig: { groupDelay: true } },
      { spawn, fetchImpl, startTimeoutMs: 200, startPollMs: 5 }
    );

    expect(results).toEqual([
      { ok: true, latency: 17 },
      { ok: true, latency: 17 },
    ]);
    expect(calls.filter((url) => url.includes('/proxies/'))).toHaveLength(2);
  });

  it('group delay 只确认失败或缺失的节点', async () => {
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      load(readFileSync(cfgFile, 'utf8'));
      return asChild(new FakeChild());
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: 200 });
      }
      if (url.includes('/group/')) {
        return new Response(
          JSON.stringify({
            p0: 11,
            p1: { message: 'timeout' },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ delay: 22 }), { status: 200 });
    });

    const results = await testWithMihomo(
      [proxy('a', 1001), proxy('b', 1002)],
      { ...opts, testConfig: { groupDelay: true } },
      { spawn, fetchImpl, startTimeoutMs: 200, startPollMs: 5 }
    );

    expect(results).toEqual([
      { ok: true, latency: 11 },
      { ok: true, latency: 22 },
    ]);
    expect(
      calls.filter((url) => url.includes('/proxies/')).map((url) => url)
    ).toHaveLength(1);
    expect(calls.find((url) => url.includes('/proxies/'))).toContain(
      '/proxies/p1/delay'
    );
  });

  it('显式关闭 groupDelayFallback 时保留整批失败结果', async () => {
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      load(readFileSync(cfgFile, 'utf8'));
      return asChild(new FakeChild());
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: 200 });
      }
      if (url.includes('/group/')) {
        return new Response('get delay: all proxies timeout', { status: 500 });
      }
      return new Response(JSON.stringify({ delay: 17 }), { status: 200 });
    });

    const results = await testWithMihomo(
      [proxy('a', 1001), proxy('b', 1002)],
      {
        ...opts,
        testConfig: { groupDelay: true, groupDelayFallback: false },
      },
      { spawn, fetchImpl, startTimeoutMs: 200, startPollMs: 5 }
    );

    expect(results).toEqual([
      { ok: false, error: 'get delay: all proxies timeout' },
      { ok: false, error: 'get delay: all proxies timeout' },
    ]);
    expect(calls.filter((url) => url.includes('/proxies/'))).toEqual([]);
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
  it('读取 nodp 时规范化 http-opts 并过滤缺少必填字段的节点', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = await mkdtemp(path.join(tmpdir(), 'tester-http-opts-'));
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
      incremental: DEFAULT_INCREMENTAL,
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
    await writeProxyFile(path.join(nodpDir, 'a_nodp.yaml'), [
      {
        name: 'http-node',
        type: 'vless',
        server: 'http.example.com',
        port: 443,
        uuid: 'u1',
        network: 'http',
        'http-opts': {
          path: '/transport',
          headers: { Host: 'http.example.com' },
        },
      },
      {
        name: 'bad-ss',
        type: 'ss',
        server: 'bad-ss.example.com',
        port: 443,
        cipher: 'auto',
      },
      {
        name: 'bad-vless',
        type: 'vless',
        server: 'bad-vless.example.com',
        port: 443,
      },
    ]);

    let captured: { proxies?: Array<Record<string, unknown>> } | undefined;
    const spawn = vi.fn((_bin: string, args: readonly string[]) => {
      const cfgFile = args[args.indexOf('-f') + 1]!;
      captured = load(readFileSync(cfgFile, 'utf8')) as typeof captured;
      return asChild(new FakeChild());
    }) as unknown as NonNullable<MihomoDeps['spawn']>;
    const spawnSync = vi.fn(() => ({ status: 0 })) as unknown as NonNullable<
      MihomoDeps['spawnSync']
    >;
    const fetchImpl = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/version')) {
        return new Response('{}', { status: 200 });
      }
      return new Response(JSON.stringify({ delay: 10 }), { status: 200 });
    });

    const summary = await testProxies(config, {
      mihomoDeps: {
        spawn,
        spawnSync,
        fetchImpl,
        startTimeoutMs: 200,
        startPollMs: 5,
      },
    });

    expect(summary.files[0]?.engine).toBe('mihomo');
    expect(summary.files[0]?.total).toBe(1);
    expect(summary.files[0]?.ok).toBe(1);
    expect(captured?.proxies).toHaveLength(1);
    expect(captured?.proxies?.[0]?.['http-opts']).toEqual({
      path: ['/transport'],
      headers: { Host: ['http.example.com'] },
    });
    expect(warn).toHaveBeenCalledWith(
      '[warn]',
      expect.stringContaining('跳过 2 个缺少必填字段的节点')
    );
    warn.mockRestore();
  });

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
      incremental: DEFAULT_INCREMENTAL,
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
