import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_INCREMENTAL, type Config } from '../src/config/schema';
import { downloadProviders } from '../src/downloader';
import { clearSingleFlight } from '../src/utils/single-flight';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'downloader-'));
  dirs.push(dir);
  return dir;
}

function makeConfig(
  dir: string,
  providers: Config['providers'],
  downloadUpdateInterval = 0
): Config {
  return {
    githubProxyConfig: path.join(dir, 'githubProxy.yaml'),
    downloadDir: path.join(dir, 'download'),
    outputDir: path.join(dir, 'output'),
    downloadUpdateInterval,
    updateInterval: 0,
    providers,
    sources: {},
    incremental: DEFAULT_INCREMENTAL,
    group: { by: 'provider' },
    test: {
      engine: 'tcp',
      mihomoPath: 'mihomo',
      mihomoPaths: { windows: [], linux: [] },
      url: 'https://www.gstatic.com/generate_204',
      timeout: 5000,
      concurrency: 50,
      cacheFingerprint: true,
    },
  };
}

afterEach(async () => {
  clearSingleFlight();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('downloadProviders single-flight', () => {
  it('同一进程内并发下载同一 URL 只发一次请求，各自落盘', async () => {
    const dir = await tempDir();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response('proxies: []\n', { status: 200 });
    }) as typeof fetch;

    const config = makeConfig(dir, [
      {
        name: 'a',
        type: 'yaml',
        mode: 'normal',
        url: ['https://example.com/shared.yaml'],
      },
      {
        name: 'b',
        type: 'yaml',
        mode: 'normal',
        url: ['https://example.com/shared.yaml'],
      },
    ]);

    const results = await downloadProviders(config, {
      proxies: [],
      concurrency: 2,
      fetchImpl,
    });

    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(calls).toBe(1);
    const files = await Promise.all(
      results.map((r) => readFile(r.path, 'utf8'))
    );
    expect(files).toEqual(['proxies: []\n', 'proxies: []\n']);
  });
});

describe('downloadProviders update interval', () => {
  it('未过期时跳过下载，过期后重新下载', async () => {
    const dir = await tempDir();
    const config = makeConfig(
      dir,
      [
        {
          name: 'a',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/data.yaml'],
        },
      ],
      60_000
    );
    const file = path.join(config.downloadDir, 'a_data.yaml');
    await mkdir(config.downloadDir, { recursive: true });
    await writeFile(file, 'old\n', 'utf8');

    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response('new\n', { status: 200 });
    }) as typeof fetch;

    const fresh = await downloadProviders(config, {
      proxies: [],
      fetchImpl,
    });
    expect(fresh[0]?.ok).toBe(true);
    expect(fresh[0]?.via).toBe('cache');
    expect(calls).toBe(0);
    expect(await readFile(file, 'utf8')).toBe('old\n');

    const past = new Date(Date.now() - 120_000);
    await utimes(file, past, past);

    const stale = await downloadProviders(config, {
      proxies: [],
      fetchImpl,
    });
    expect(stale[0]?.ok).toBe(true);
    expect(stale[0]?.via).not.toBe('cache');
    expect(calls).toBe(1);
    expect(await readFile(file, 'utf8')).toBe('new\n');
  });

  it('只跳过已新鲜的文件，其余文件照常下载', async () => {
    const dir = await tempDir();
    const config = makeConfig(
      dir,
      [
        {
          name: 'a',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/shared.yaml'],
        },
        {
          name: 'b',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/shared.yaml'],
        },
      ],
      60_000
    );
    await mkdir(config.downloadDir, { recursive: true });
    const freshFile = path.join(config.downloadDir, 'a_shared.yaml');
    await writeFile(freshFile, 'cached\n', 'utf8');

    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response('downloaded\n', { status: 200 });
    }) as typeof fetch;

    const results = await downloadProviders(config, {
      proxies: [],
      concurrency: 2,
      fetchImpl,
    });

    expect(calls).toBe(1);
    expect(results.map((r) => r.via)).toEqual(['cache', 'direct']);
    expect(await readFile(freshFile, 'utf8')).toBe('cached\n');
    expect(
      await readFile(path.join(config.downloadDir, 'b_shared.yaml'), 'utf8')
    ).toBe('downloaded\n');
  });

  it('全部文件命中缓存时不调用 GitHub 代理测速', async () => {
    const dir = await tempDir();
    const githubProxyConfig = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      githubProxyConfig,
      `updateInterval: 0
latencyTest:
  timeout: 100
  concurrency: 1
proxies:
  - https://proxy.example
providers:
  - name: api
    type: json
    api: https://api.example/list
    path: data
    urlField: url
`,
      'utf8'
    );
    const config = makeConfig(
      dir,
      [
        {
          name: 'a',
          type: 'yaml',
          mode: 'normal',
          url: ['https://raw.githubusercontent.com/o/r/main/x.yaml'],
        },
      ],
      60_000
    );
    config.githubProxyConfig = githubProxyConfig;
    await mkdir(config.downloadDir, { recursive: true });
    await writeFile(
      path.join(config.downloadDir, 'a_x.yaml'),
      'cached\n',
      'utf8'
    );

    const calls: string[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url === 'https://api.example/list') {
        return new Response(
          JSON.stringify({ data: [{ url: 'https://other.example' }] })
        );
      }
      if (
        url.startsWith('https://proxy.example/') ||
        url.startsWith('https://other.example/')
      ) {
        return new Response('node_modules\n');
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const results = await downloadProviders(config, { fetchImpl });

    expect(results[0]?.via).toBe('cache');
    // 不应请求代理源 API，也不应发任何测速请求
    expect(calls).toEqual([]);
  });

  it('部分文件命中缓存时仍会执行 GitHub 代理测速', async () => {
    const dir = await tempDir();
    const githubProxyConfig = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      githubProxyConfig,
      `updateInterval: 0
latencyTest:
  timeout: 100
  concurrency: 1
proxies:
  - https://proxy.example
providers:
  - name: api
    type: json
    api: https://api.example/list
    path: data
    urlField: url
`,
      'utf8'
    );
    const config = makeConfig(
      dir,
      [
        {
          name: 'a',
          type: 'yaml',
          mode: 'normal',
          url: ['https://raw.githubusercontent.com/o/r/main/x.yaml'],
        },
        {
          name: 'b',
          type: 'yaml',
          mode: 'normal',
          url: ['https://raw.githubusercontent.com/o/r/main/y.yaml'],
        },
      ],
      60_000
    );
    config.githubProxyConfig = githubProxyConfig;
    await mkdir(config.downloadDir, { recursive: true });
    await writeFile(
      path.join(config.downloadDir, 'a_x.yaml'),
      'cached\n',
      'utf8'
    );

    const calls: string[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url === 'https://api.example/list') {
        return new Response(
          JSON.stringify({ data: [{ url: 'https://other.example' }] })
        );
      }
      if (
        url.startsWith('https://proxy.example/') ||
        url.startsWith('https://other.example/')
      ) {
        return new Response('node_modules\n');
      }
      if (url.startsWith('https://proxy.example/https://raw.githubusercontent.com/o/r/main/y.yaml')) {
        return new Response('downloaded\n', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const results = await downloadProviders(config, { fetchImpl });

    expect(results[0]?.via).toBe('cache');
    expect(results[1]?.ok).toBe(true);
    expect(results[1]?.via).not.toBe('cache');
    // 部分命中缓存时仍要请求代理源 API 并发本机测速
    expect(calls).toContain('https://api.example/list');
    expect(calls.some((url) => url.startsWith('https://proxy.example/'))).toBe(
      true
    );
    expect(calls.some((url) => url.startsWith('https://other.example/'))).toBe(
      true
    );
  });

  it('没有 GitHub 地址需要下载时不调用 GitHub 代理测速', async () => {
    const dir = await tempDir();
    const githubProxyConfig = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      githubProxyConfig,
      `updateInterval: 0
latencyTest:
  timeout: 100
  concurrency: 1
providers:
  - name: api
    type: json
    api: https://api.example/list
    path: data
    urlField: url
`,
      'utf8'
    );
    const config = makeConfig(dir, [
      {
        name: 'a',
        type: 'yaml',
        mode: 'normal',
        url: ['https://example.com/plain.yaml'],
      },
    ]);
    config.githubProxyConfig = githubProxyConfig;

    const calls: string[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      return new Response('downloaded\n', { status: 200 });
    }) as typeof fetch;

    const results = await downloadProviders(config, { fetchImpl });

    expect(results[0]?.ok).toBe(true);
    expect(calls).toEqual(['https://example.com/plain.yaml']);
  });
});

describe('downloadProviders provider mode', () => {
  it('mode: unused 仍正常下载', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, [
      {
        name: 'unused',
        type: 'yaml',
        mode: 'unused',
        url: ['https://example.com/unused.yaml'],
      },
    ]);
    const fetchImpl = (async () =>
      new Response('proxies: []\n', { status: 200 })) as typeof fetch;

    const results = await downloadProviders(config, {
      proxies: [],
      fetchImpl,
    });

    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.via).not.toBe('cache');
    expect(
      await readFile(
        path.join(config.downloadDir, 'unused_unused.yaml'),
        'utf8'
      )
    ).toBe('proxies: []\n');
  });
});
