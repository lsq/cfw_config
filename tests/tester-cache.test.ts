import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_INCREMENTAL, type Config } from '../src/config/schema';
import { writeNodpMeta } from '../src/dedupe/meta';
import { readProxyFile, writeProxyFile } from '../src/output';
import { testProxies } from '../src/tester';
import { testCacheFile, type TestCacheEntry } from '../src/tester/cache';
import { manifestFile, readTestedManifest } from '../src/tester/manifest';
import type { MihomoDeps } from '../src/tester/mihomo';
import type { ClashProxy } from '../src/types';
import {
  clearSingleFlight,
  singleFlightSize,
} from '../src/utils/single-flight';

const { testWithTcp } = vi.hoisted(() => ({ testWithTcp: vi.fn() }));

vi.mock('../src/tester/tcp', () => ({ testWithTcp }));

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'tester-cache-'));
  dirs.push(dir);
  return dir;
}

type ConfigOverrides = Partial<Omit<Config, 'test'>> & {
  test?: Partial<Config['test']>;
};

function makeConfig(dir: string, overrides: ConfigOverrides = {}): Config {
  const base: Config = {
    githubProxyConfig: path.join(dir, 'githubProxy.yaml'),
    downloadDir: path.join(dir, 'download'),
    outputDir: path.join(dir, 'output'),
    downloadUpdateInterval: 0,
    updateInterval: 60_000,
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
      engine: 'tcp',
      mihomoPath: 'mihomo',
      mihomoPaths: { windows: [], linux: [] },
      url: 'https://test.example/204',
      timeout: 100,
      concurrency: 2,
      cacheFingerprint: true,
    },
  };
  return {
    ...base,
    ...overrides,
    test: { ...base.test, ...(overrides.test ?? {}) },
  };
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

async function writeNodp(
  config: Config,
  key: string,
  proxies: ClashProxy[]
): Promise<void> {
  const dir = path.join(config.outputDir, 'nodp');
  await mkdir(dir, { recursive: true });
  await writeProxyFile(path.join(dir, `${key}_nodp.yaml`), proxies);
}

async function writeMeta(
  config: Config,
  key: string,
  providers: Record<string, string>
): Promise<void> {
  await writeNodpMeta(path.join(config.outputDir, 'nodp'), {
    [key]: providers,
  });
}

async function readCache(dir: string): Promise<Record<string, TestCacheEntry>> {
  const raw = await readFile(
    testCacheFile(path.join(dir, 'output', 'tested')),
    'utf8'
  );
  return (JSON.parse(raw) as { files: Record<string, TestCacheEntry> }).files;
}

async function fileExists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

beforeEach(() => {
  testWithTcp.mockReset();
  testWithTcp.mockImplementation(async (proxies: readonly ClashProxy[]) =>
    proxies.map((p) => ({ ok: true, latency: Number(p.port) || 1 }))
  );
});

afterEach(async () => {
  clearSingleFlight();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('Stage 3 per-file test cache', () => {
  it('同一进程内相同测速请求并发调用只执行一次并共享结果', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    testWithTcp.mockImplementation(async (proxies: readonly ClashProxy[]) => {
      await gate;
      return proxies.map((p) => ({
        ok: true,
        latency: Number(p.port) || 1,
      }));
    });

    const first = testProxies(config);
    const second = testProxies(config);
    await vi.waitFor(() => {
      expect(singleFlightSize()).toBe(1);
      expect(testWithTcp).toHaveBeenCalledTimes(1);
    });

    release();
    const [a, b] = await Promise.all([first, second]);

    expect(a).toBe(b);
    expect(testWithTcp).toHaveBeenCalledTimes(1);
    expect(singleFlightSize()).toBe(0);
  });

  it('日志和 report 记录本次测速配置', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);

    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let lines = '';
    try {
      await testProxies(config);
      lines = log.mock.calls
        .map((args) => args.map(String).join(' '))
        .join('\n');
    } finally {
      log.mockRestore();
    }

    expect(lines).toContain('[test] 配置:');
    expect(lines).toContain('"concurrency":2');

    const report = JSON.parse(
      await readFile(
        path.join(config.outputDir, 'tested', 'a_tested.report.json'),
        'utf8'
      )
    ) as { config?: Record<string, unknown> };
    expect(report.config).toMatchObject({
      requestedEngine: 'tcp',
      engine: 'tcp',
      testUrl: 'https://test.example/204',
      timeoutMs: 100,
      concurrency: 2,
      updateIntervalMs: 60_000,
      cacheFingerprint: true,
      force: false,
    });
  });

  it('首次测速后按文件命中缓存，不再启动测试', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001), proxy('a2', 1002)]);

    const first = await testProxies(config);
    expect(testWithTcp).toHaveBeenCalledTimes(1);
    expect(first.files[0]?.cached).toBe(false);
    expect(first.files[0]?.engine).toBe('tcp');

    const cache = await readCache(dir);
    expect(cache.a?.total).toBe(2);
    expect(cache.a?.requestedEngine).toBe('tcp');

    testWithTcp.mockClear();
    const second = await testProxies(config);
    expect(testWithTcp).not.toHaveBeenCalled();
    expect(second.files[0]?.cached).toBe(true);
    expect(second.files[0]?.cacheAgeMs).toBeGreaterThanOrEqual(0);
  });

  it('全部命中缓存时不刷新 manifest 的 generatedAt', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    const before = await readTestedManifest(
      path.join(config.outputDir, 'tested')
    );
    expect(before).not.toBeNull();
    const rawBefore = await readFile(
      manifestFile(path.join(config.outputDir, 'tested')),
      'utf8'
    );
    await new Promise((resolve) => setTimeout(resolve, 20));

    testWithTcp.mockClear();
    await testProxies(config);

    expect(testWithTcp).not.toHaveBeenCalled();
    const rawAfter = await readFile(
      manifestFile(path.join(config.outputDir, 'tested')),
      'utf8'
    );
    expect(rawAfter).toBe(rawBefore);
  });

  it('force 在间隔内也强制重新测速', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    testWithTcp.mockClear();
    const forced = await testProxies(config, { force: true });
    expect(testWithTcp).toHaveBeenCalledTimes(1);
    expect(forced.files[0]?.cached).toBe(false);
  });

  it('fingerprint 变化会使文件缓存失效', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    testWithTcp.mockClear();
    await writeNodp(config, 'a', [proxy('a1', 2001)]);
    const second = await testProxies(config);
    expect(testWithTcp).toHaveBeenCalledTimes(1);
    expect(second.files[0]?.cached).toBe(false);
  });

  it('mihomo 路径变化不影响文件缓存', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    testWithTcp.mockClear();
    config.test.mihomoPath = '/other/mihomo';
    const second = await testProxies(config);
    expect(testWithTcp).not.toHaveBeenCalled();
    expect(second.files[0]?.cached).toBe(true);
  });

  it('并发数变化会使文件缓存失效，但复用节点缓存', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    testWithTcp.mockClear();
    config.test.concurrency = 4;
    const second = await testProxies(config);
    expect(testWithTcp).not.toHaveBeenCalled();
    expect(second.files[0]?.cached).toBe(false);
  });

  it('关闭 cacheFingerprint 后内容变化仍按时间复用', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, {
      test: { cacheFingerprint: false },
    });
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    testWithTcp.mockClear();
    await writeNodp(config, 'a', [proxy('a1', 2001)]);
    const second = await testProxies(config);
    expect(testWithTcp).not.toHaveBeenCalled();
    expect(second.files[0]?.cached).toBe(true);
  });

  it('只重新测试未命中的文件', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await writeNodp(config, 'b', [proxy('b1', 1002)]);
    await testProxies(config);

    testWithTcp.mockClear();
    await writeNodp(config, 'b', [proxy('b1', 1002), proxy('b2', 1003)]);
    const second = await testProxies(config);

    expect(testWithTcp).toHaveBeenCalledTimes(1);
    const tested = testWithTcp.mock.calls[0]?.[0] as ClashProxy[];
    expect(tested.map((p) => p.name)).toEqual(['b2']);
    expect(second.files.find((f) => f.key === 'a')?.cached).toBe(true);
    expect(second.files.find((f) => f.key === 'b')?.cached).toBe(false);
    expect(
      (
        await readProxyFile(
          path.join(config.outputDir, 'tested', 'b_tested.yaml')
        )
      ).map((item) => item.name)
    ).toEqual(['b1', 'b2']);
  });

  it('缓存过期、配置变化或产物缺失时重新测速', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    const testedDir = path.join(config.outputDir, 'tested');
    const cachePath = testCacheFile(testedDir);
    const data = JSON.parse(await readFile(cachePath, 'utf8')) as {
      files: Record<string, TestCacheEntry>;
    };
    data.files.a!.at = Date.now() - 120_000;
    await writeFile(cachePath, JSON.stringify(data, null, 2), 'utf8');

    testWithTcp.mockClear();
    expect((await testProxies(config)).files[0]?.cached).toBe(false);
    expect(testWithTcp).toHaveBeenCalledTimes(1);

    testWithTcp.mockClear();
    await rm(path.join(testedDir, 'a_tested.yaml'), { force: true });
    expect((await testProxies(config)).files[0]?.cached).toBe(false);
    expect(testWithTcp).toHaveBeenCalledTimes(1);

    testWithTcp.mockClear();
    await rm(path.join(testedDir, 'a_tested.report.json'), { force: true });
    expect((await testProxies(config)).files[0]?.cached).toBe(false);
    expect(testWithTcp).toHaveBeenCalledTimes(1);

    const data2 = JSON.parse(await readFile(cachePath, 'utf8')) as {
      files: Record<string, TestCacheEntry>;
    };
    data2.files.a!.requestedEngine = 'mihomo';
    await writeFile(cachePath, JSON.stringify(data2, null, 2), 'utf8');
    testWithTcp.mockClear();
    expect((await testProxies(config)).files[0]?.cached).toBe(false);
    expect(testWithTcp).toHaveBeenCalledTimes(1);
  });

  it('取消测速时不提交新 manifest，保留上一版 tested 快照', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    const testedDir = path.join(config.outputDir, 'tested');
    const manifestBefore = await readFile(manifestFile(testedDir), 'utf8');
    const yamlBefore = await readFile(
      path.join(testedDir, 'a_tested.yaml'),
      'utf8'
    );

    testWithTcp.mockClear();
    await writeNodp(config, 'a', [proxy('a1', 2001)]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    testWithTcp.mockImplementation(async (proxies: readonly ClashProxy[]) => {
      await gate;
      return proxies.map((p) => ({ ok: true, latency: Number(p.port) || 1 }));
    });

    const controller = new AbortController();
    const running = testProxies(config, { signal: controller.signal });
    await vi.waitFor(() => expect(testWithTcp).toHaveBeenCalledTimes(1));
    controller.abort();
    release();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });

    expect(await readFile(manifestFile(testedDir), 'utf8')).toBe(
      manifestBefore
    );
    expect(await readFile(path.join(testedDir, 'a_tested.yaml'), 'utf8')).toBe(
      yamlBefore
    );
  });

  it('删除 _nodp.yaml 后清理对应 tested 产物和缓存', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await writeNodp(config, 'b', [proxy('b1', 1002)]);
    await testProxies(config);

    const testedDir = path.join(config.outputDir, 'tested');
    await rm(path.join(config.outputDir, 'nodp', 'b_nodp.yaml'));
    testWithTcp.mockClear();
    const summary = await testProxies(config);

    expect(testWithTcp).not.toHaveBeenCalled();
    expect(summary.files.map((f) => f.key)).toEqual(['a']);
    expect(await fileExists(path.join(testedDir, 'b_tested.yaml'))).toBe(false);
    expect(await fileExists(path.join(testedDir, 'b_tested.report.json'))).toBe(
      false
    );
    expect((await readCache(dir)).b).toBeUndefined();
  });

  it('缓存文件损坏时忽略并重新测速', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    const testedDir = path.join(config.outputDir, 'tested');
    await mkdir(testedDir, { recursive: true });
    await writeFile(testCacheFile(testedDir), '{bad', 'utf8');
    await writeNodp(config, 'a', [proxy('a1', 1001)]);

    const summary = await testProxies(config);
    expect(summary.files[0]?.cached).toBe(false);
    expect(testWithTcp).toHaveBeenCalledTimes(1);
    expect((await readCache(dir)).a?.total).toBe(1);
  });
});

describe('Stage 3 node-level test cache', () => {
  it('同一文件新增节点时只测新节点并复用旧节点结果', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    const first = await testProxies(config);
    expect(first.files[0]?.cached).toBe(false);

    testWithTcp.mockClear();
    await writeNodp(config, 'a', [proxy('a1', 1001), proxy('a2', 1002)]);
    const second = await testProxies(config);

    expect(testWithTcp).toHaveBeenCalledTimes(1);
    const tested = testWithTcp.mock.calls[0]?.[0] as ClashProxy[];
    expect(tested.map((p) => p.name)).toEqual(['a2']);
    expect(second.files[0]).toMatchObject({
      key: 'a',
      total: 2,
      ok: 2,
      cached: false,
    });
    expect(
      (
        await readProxyFile(
          path.join(config.outputDir, 'tested', 'a_tested.yaml')
        )
      ).map((item) => item.name)
    ).toEqual(['a1', 'a2']);
  });

  it('单个节点配置变化只重测该节点', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001), proxy('a2', 1002)]);
    await testProxies(config);

    testWithTcp.mockClear();
    await writeNodp(config, 'a', [proxy('a1', 1001), proxy('a2', 2002)]);
    const second = await testProxies(config);

    expect(testWithTcp).toHaveBeenCalledTimes(1);
    const tested = testWithTcp.mock.calls[0]?.[0] as ClashProxy[];
    expect(tested.map((p) => p.name)).toEqual(['a2']);
    expect(second.files[0]).toMatchObject({ total: 2, ok: 2 });
    expect(
      (
        await readProxyFile(
          path.join(config.outputDir, 'tested', 'a_tested.yaml')
        )
      ).map((item) => item.name)
    ).toEqual(['a1', 'a2']);
  });

  it('force 同时绕过节点级缓存', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    testWithTcp.mockClear();
    await writeNodp(config, 'a', [proxy('a1', 1001), proxy('a2', 1002)]);
    const forced = await testProxies(config, { force: true });

    expect(testWithTcp).toHaveBeenCalledTimes(1);
    const tested = testWithTcp.mock.calls[0]?.[0] as ClashProxy[];
    expect(tested.map((p) => p.name)).toEqual(['a1', 'a2']);
    expect(forced.files[0]?.cached).toBe(false);
  });

  it('URL 或超时变化会清空节点缓存', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    const mutations: Array<() => void> = [
      () => {
        config.test.url = 'https://test.example/205';
      },
      () => {
        config.test.timeout = 200;
      },
    ];

    for (const mutate of mutations) {
      testWithTcp.mockClear();
      mutate();
      const summary = await testProxies(config);

      expect(summary.files[0]?.cached).toBe(false);
      expect(testWithTcp).toHaveBeenCalledTimes(1);
      const tested = testWithTcp.mock.calls[0]?.[0] as ClashProxy[];
      expect(tested.map((p) => p.name)).toEqual(['a1']);
    }
  });

  it('mihomo 路径变化不会清空节点缓存', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    await writeNodp(config, 'a', [proxy('a1', 1001)]);
    await testProxies(config);

    config.test.mihomoPath = '/other/mihomo';
    await writeNodp(config, 'a', [proxy('a1', 1001), proxy('a2', 1002)]);
    testWithTcp.mockClear();
    const second = await testProxies(config);

    expect(second.files[0]?.cached).toBe(false);
    expect(testWithTcp).toHaveBeenCalledTimes(1);
    const tested = testWithTcp.mock.calls[0]?.[0] as ClashProxy[];
    expect(tested.map((p) => p.name)).toEqual(['a2']);
    expect(
      (
        await readProxyFile(
          path.join(config.outputDir, 'tested', 'a_tested.yaml')
        )
      ).map((item) => item.name)
    ).toEqual(['a1', 'a2']);
  });
});

describe('Stage 3 provider mode', () => {
  it('skipTest 节点不调用测速引擎，直接输出并在 report 标记 bypass', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, {
      providers: [
        {
          name: 'p',
          type: 'yaml',
          mode: 'skipTest',
          url: ['https://example.com/a.yaml'],
        },
      ],
    });
    await writeNodp(config, 'p', [proxy('a1', 1001), proxy('a2', 1002)]);
    await writeMeta(config, 'p', { a1: 'p', a2: 'p' });

    const summary = await testProxies(config);

    expect(testWithTcp).not.toHaveBeenCalled();
    expect(summary.files[0]).toMatchObject({
      key: 'p',
      total: 2,
      ok: 2,
      bypassed: 2,
      engine: 'tcp',
      cached: false,
    });
    expect(
      (
        await readProxyFile(
          path.join(config.outputDir, 'tested', 'p_tested.yaml')
        )
      ).map((item) => item.name)
    ).toEqual(['a1', 'a2']);

    const report = JSON.parse(
      await readFile(
        path.join(config.outputDir, 'tested', 'p_tested.report.json'),
        'utf8'
      )
    ) as {
      total: number;
      tested: number;
      bypassed: number;
      ok: number;
      results: Array<{
        name: string;
        ok: boolean;
        bypassed?: boolean;
        bypassReason?: string;
      }>;
    };
    expect(report).toMatchObject({
      total: 2,
      tested: 0,
      bypassed: 2,
      ok: 2,
    });
    expect(report.results).toEqual([
      {
        name: 'a1',
        type: 'ss',
        server: '127.0.0.1',
        port: 1001,
        ok: true,
        bypassed: true,
        bypassReason: 'provider skipTest',
      },
      {
        name: 'a2',
        type: 'ss',
        server: '127.0.0.1',
        port: 1002,
        ok: true,
        bypassed: true,
        bypassReason: 'provider skipTest',
      },
    ]);
  });

  it('混合文件先输出测速成功节点（延迟升序），再追加 bypass 节点', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, {
      providers: [
        {
          name: 'normal',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/a.yaml'],
        },
        {
          name: 'skip',
          type: 'yaml',
          mode: 'skipTest',
          url: ['https://example.com/b.yaml'],
        },
      ],
    });
    config.group = { by: 'region' };
    await writeNodp(config, 'HK', [
      proxy('normal-slow', 50),
      proxy('normal-fast', 10),
      proxy('bypass-1', 100),
      proxy('bypass-2', 200),
    ]);
    await writeMeta(config, 'HK', {
      'normal-slow': 'normal',
      'normal-fast': 'normal',
      'bypass-1': 'skip',
      'bypass-2': 'skip',
    });

    const summary = await testProxies(config);

    expect(testWithTcp).toHaveBeenCalledTimes(1);
    expect(testWithTcp.mock.calls[0]?.[0]).toHaveLength(2);
    expect(
      (
        await readProxyFile(
          path.join(config.outputDir, 'tested', 'HK_tested.yaml')
        )
      ).map((item) => item.name)
    ).toEqual(['normal-fast', 'normal-slow', 'bypass-1', 'bypass-2']);
    expect(summary.files[0]).toMatchObject({
      total: 4,
      ok: 4,
      bypassed: 2,
    });
  });

  it('全部为 skipTest 时不启动 mihomo', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, {
      providers: [
        {
          name: 'p',
          type: 'yaml',
          mode: 'skipTest',
          url: ['https://example.com/a.yaml'],
        },
      ],
      test: { engine: 'mihomo' },
    });
    await writeNodp(config, 'p', [proxy('a1', 1001)]);
    await writeMeta(config, 'p', { a1: 'p' });
    const spawn = vi.fn();

    const summary = await testProxies(config, {
      mihomoDeps: {
        spawn: spawn as unknown as NonNullable<MihomoDeps['spawn']>,
      },
    });

    expect(spawn).not.toHaveBeenCalled();
    expect(summary.engine).toBe('mihomo');
    expect(summary.files[0]).toMatchObject({
      total: 1,
      ok: 1,
      bypassed: 1,
    });
  });

  it('unused 节点即使出现在 nodp/meta 中也忽略', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, {
      providers: [
        {
          name: 'normal',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/a.yaml'],
        },
        {
          name: 'unused',
          type: 'yaml',
          mode: 'unused',
          url: ['https://example.com/b.yaml'],
        },
      ],
    });
    await writeNodp(config, 'mixed', [
      proxy('normal', 1001),
      proxy('unused', 1002),
    ]);
    await writeMeta(config, 'mixed', { normal: 'normal', unused: 'unused' });

    const summary = await testProxies(config);

    expect(testWithTcp).toHaveBeenCalledTimes(1);
    expect(testWithTcp.mock.calls[0]?.[0]).toHaveLength(1);
    expect(
      (
        await readProxyFile(
          path.join(config.outputDir, 'tested', 'mixed_tested.yaml')
        )
      ).map((item) => item.name)
    ).toEqual(['normal']);
    expect(summary.files[0]).toMatchObject({ total: 1, ok: 1 });
  });

  it('provider mode 变化会使测速缓存失效', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, {
      providers: [
        {
          name: 'p',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/a.yaml'],
        },
      ],
    });
    await writeNodp(config, 'p', [proxy('a1', 1001)]);
    await writeMeta(config, 'p', { a1: 'p' });

    const first = await testProxies(config);
    expect(first.files[0]?.cached).toBe(false);
    expect(testWithTcp).toHaveBeenCalledTimes(1);

    testWithTcp.mockClear();
    config.providers[0]!.mode = 'skipTest';
    const second = await testProxies(config);

    expect(testWithTcp).not.toHaveBeenCalled();
    expect(second.files[0]?.cached).toBe(false);
    expect(second.files[0]).toMatchObject({ total: 1, ok: 1, bypassed: 1 });
    expect((await readCache(dir)).p?.bypassed).toBe(1);
  });
});
