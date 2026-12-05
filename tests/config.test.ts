import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, loadGithubProxyConfig } from '../src/config/load';
import { ConfigSchema, GithubProxyConfigSchema } from '../src/config/schema';

const provider = {
  name: 'p',
  type: 'json',
  api: 'https://api.example/list',
  path: 'data',
  urlField: 'url',
};

describe('GithubProxyConfigSchema proxies', () => {
  it('省略 proxies 时默认为空数组', () => {
    const cfg = GithubProxyConfigSchema.parse({ providers: [provider] });
    expect(cfg.proxies).toEqual([]);
  });

  it('接受裸域名和完整 URL，保留原始值供后续规范化', () => {
    const cfg = GithubProxyConfigSchema.parse({
      proxies: ['gh.dpik.top', 'https://gh-proxy.com/'],
      providers: [provider],
    });
    expect(cfg.proxies).toEqual(['gh.dpik.top', 'https://gh-proxy.com/']);
  });

  it('updateInterval 默认关闭，cacheFile 默认相对配置文件', () => {
    const cfg = GithubProxyConfigSchema.parse({ providers: [provider] });
    expect(cfg.updateInterval).toBe(0);
    expect(cfg.cacheFile).toBe('./githubProxy.cache.json');
  });

  it('加载配置时把 cacheFile 解析到配置文件所在目录', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ghp-config-'));
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      file,
      `updateInterval: 1000
cacheFile: ./cache.json
providers:
  - name: p
    type: json
    api: https://api.example/list
    path: data
    urlField: url
`,
      'utf8'
    );

    try {
      const cfg = await loadGithubProxyConfig(file);
      expect(cfg.updateInterval).toBe(1000);
      expect(cfg.cacheFile).toBe(path.join(dir, 'cache.json'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('ConfigSchema downloadUpdateInterval', () => {
  const providers = [
    {
      name: 'p',
      type: 'yaml' as const,
      url: ['https://example.com/a.yaml'],
    },
  ];

  it('默认关闭下载缓存', () => {
    const cfg = ConfigSchema.parse({ providers });
    expect(cfg.downloadUpdateInterval).toBe(0);
  });

  it('接受毫秒间隔', () => {
    const cfg = ConfigSchema.parse({
      downloadUpdateInterval: 60_000,
      providers,
    });
    expect(cfg.downloadUpdateInterval).toBe(60_000);
  });

  it('Stage 3 测速缓存默认关闭，fingerprint 默认开启', () => {
    const cfg = ConfigSchema.parse({ providers });
    expect(cfg.updateInterval).toBe(0);
    expect(cfg.test.cacheFingerprint).toBe(true);
    expect(cfg.test.mihomoPaths).toEqual({ windows: [], linux: [] });
  });

  it('增量测速默认不做 L0 DNS，L2 使用 HTTP URL 和专用 DNS', () => {
    const cfg = ConfigSchema.parse({
      providers,
      incremental: {
        l2: {
          dns: {
            'proxy-server-nameserver': ['https://doh.pub/dns-query'],
          },
        },
      },
    });
    expect(cfg.incremental.l0).toEqual({ enabled: true, concurrency: 100 });
    expect(cfg.incremental.l1.mode).toBe('advisory');
    expect(cfg.incremental.l2.url).toBe('http://www.gstatic.com/generate_204');
    expect(cfg.incremental.l2.groupDelay).toBe(true);
    expect(cfg.incremental.l2.groupDelayTimeoutMs).toBe(120_000);
    expect(cfg.incremental.l2.groupDelayFallback).toBe(true);
    expect(cfg.incremental.l2.unifiedDelay).toBe(true);
    expect(cfg.incremental.l2.logLevel).toBe('silent');
    expect(cfg.incremental.l2.dns).toMatchObject({
      enable: true,
      'proxy-server-nameserver': ['https://doh.pub/dns-query'],
    });
  });

  it('接受 Stage 3 间隔和 fingerprint 开关', () => {
    const cfg = ConfigSchema.parse({
      updateInterval: 30_000,
      test: { cacheFingerprint: false },
      providers,
    });
    expect(cfg.updateInterval).toBe(30_000);
    expect(cfg.test.cacheFingerprint).toBe(false);
  });

  it('provider mode 默认 normal，并接受 skipTest / unused', () => {
    const defaulted = ConfigSchema.parse({ providers });
    expect(defaulted.providers[0]?.mode).toBe('normal');

    const explicit = ConfigSchema.parse({
      providers: [
        { ...providers[0], name: 'normal' },
        { ...providers[0], name: 'skip', mode: 'skipTest' },
        { ...providers[0], name: 'unused', mode: 'unused' },
      ],
    });
    expect(explicit.providers.map((p) => p.mode)).toEqual([
      'normal',
      'skipTest',
      'unused',
    ]);

    expect(() =>
      ConfigSchema.parse({
        providers: [{ ...providers[0], mode: 'invalid' }],
      })
    ).toThrow();
  });

  it('加载配置时把 mihomoPaths 的相对路径解析到配置目录', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'config-mihomo-'));
    const file = path.join(dir, 'config.yaml');
    await writeFile(
      file,
      `providers:
  - name: p
    type: yaml
    url:
      - https://example.com/a.yaml
test:
  mihomoPaths:
    windows:
      - ./bin/mihomo.exe
    linux:
      - ./bin/mihomo
`,
      'utf8'
    );

    try {
      const cfg = await loadConfig(file);
      expect(cfg.test.mihomoPaths.windows).toEqual([
        path.join(dir, 'bin', 'mihomo.exe'),
      ]);
      expect(cfg.test.mihomoPaths.linux).toEqual([
        path.join(dir, 'bin', 'mihomo'),
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
