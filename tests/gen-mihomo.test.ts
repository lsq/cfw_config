import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import axios from 'axios';
import { load } from 'js-yaml';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { hashFile, hashText } from '../src/tester/manifest';
import * as mihomoSources from '../mihomo-sources.js';

const githubProxyMock = vi.hoisted(() => ({
  getFastestProxy: vi.fn(async () => ({
    success: true,
    source: 'https://fast-proxy.example',
  })),
}));

// genMihomo.js 已不再 import githubProxy.js；保留 mock 以防回归。
vi.mock('../githubProxy.js', () => githubProxyMock);

const genMihomo = await import('../genMihomo.js');

const dirs: string[] = [];
const templateFile = path.join(
  __dirname,
  '..',
  'downloads',
  'test-template_template.yaml'
);

function configuredOutput(source: string, miCfg: string): string {
  return process.platform === 'win32' && source === 'custom'
    ? path.resolve('t_modified.yaml')
    : miCfg;
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gen-mihomo-'));
  dirs.push(dir);
  return dir;
}

function mainYaml(): string {
  return `proxies: []
proxy-groups:
  - name: PROXY
    type: select
    proxies: []
rules: []
`;
}

function nodeYaml(name = 'n1'): string {
  return `proxies:
  - name: ${name}
    type: ss
    server: 1.2.3.4
    port: 8388
    password: p
    cipher: aes-128-gcm
`;
}

async function writeBaseConfig(dir: string, extra = ''): Promise<string> {
  const file = path.join(dir, 'config.yaml');
  await writeFile(
    file,
    `method: 1
downloadDir: ./downloads
outputDir: ./outputs
providers:
  - name: main
    type: yaml
    main: true
    url: [https://example.com/main.yaml]
  - name: node
    type: yaml
    url: [https://example.com/node.yaml]
sources:
  custom:
    type: config
  jiedian:
    type: file
    providersFile: ./jd.yaml
test:
  engine: tcp
  url: https://example.com/204
  timeout: 100
  concurrency: 1
${extra}`,
    'utf8'
  );
  return file;
}

function mockDownloads(): void {
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    if (url === 'https://example.com/main.yaml') return { data: mainYaml() };
    if (url === 'https://example.com/node.yaml') return { data: nodeYaml() };
    if (url === 'https://example.com/jd.yaml') return { data: nodeYaml('jd1') };
    if (url === 'https://example.com/template.yaml') {
      return {
        data: `proxy-providers:
  PF: &PF { type: file, interval: 3600 }
  PU: &PU { type: http, interval: 3600 }
  old:
    <<: *PU
    url: https://old.example/x
proxy-groups:
  - name: PROXY
    type: select
    proxies: [old]
rules: []
`,
      };
    }
    throw new Error(`unexpected download: ${url}`);
  });
}

beforeAll(async () => {
  await rm(templateFile, { force: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

afterAll(async () => {
  await rm(templateFile, { force: true });
});

describe('genMihomo method 1', () => {
  it('custom useTested=false 使用共享主配置和 provider 节点', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir);
    mockDownloads();
    const out = path.join(dir, 'generated.yaml');

    const text = await genMihomo.genClashCfg({
      configPath,
      source: 'custom',
      useTested: false,
      miCfg: out,
    });
    const cfg = load(text) as {
      proxies: Array<{ name: string }>;
      'proxy-groups': Array<{ name: string }>;
    };

    expect(cfg.proxies.map((p) => p.name)).toContain('node|n1');
    expect(cfg['proxy-groups'].map((g) => g.name)).toContain('node|0');
    expect(await readFile(configuredOutput('custom', out), 'utf8')).toBe(text);
    expect(
      await readFile(
        path.join(dir, 'outputs', 'custom', 'generated', 'mihomo.yaml'),
        'utf8'
      )
    ).toBe(text);
  });

  it('jiedian 使用 jd.yaml 的节点和共享 main 配置', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir);
    await writeFile(
      path.join(dir, 'jd.yaml'),
      '- name: jd\n  type: yaml\n  url: [https://example.com/jd.yaml]\n',
      'utf8'
    );
    mockDownloads();

    const text = await genMihomo.genClashCfg({
      configPath,
      source: 'jiedian',
      useTested: false,
      miCfg: path.join(dir, 'generated.yaml'),
    });
    const cfg = load(text) as {
      proxies: Array<{ name: string }>;
    };
    expect(cfg.proxies.map((p) => p.name)).toContain('jd|jd1');
    expect(
      await readFile(
        path.join(dir, 'outputs', 'jiedian', 'generated', 'mihomo.yaml'),
        'utf8'
      )
    ).toBe(text);
  });

  it('useTested=true 只追加 tested 节点并复用 manifest', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir);
    const testedDir = path.join(dir, 'outputs', 'custom', 'tested');
    const yamlFile = path.join(testedDir, 'node_tested.yaml');
    const reportFile = path.join(testedDir, 'node_tested.report.json');
    await mkdir(testedDir, { recursive: true });
    await writeFile(yamlFile, nodeYaml('tested1'), 'utf8');
    await writeFile(reportFile, '{"ok":1}\n', 'utf8');
    const rawConfig = load(await readFile(configPath, 'utf8'));
    await writeFile(
      path.join(testedDir, '.manifest.json'),
      JSON.stringify(
        {
          version: 1,
          source: 'custom',
          epoch: 1,
          generatedAt: new Date().toISOString(),
          providersHash: mihomoSources.providersHash(
            (rawConfig as { providers: unknown[] }).providers
          ),
          testHash: mihomoSources.testConfigHash(rawConfig, dir),
          files: [
            {
              key: 'node',
              yaml: 'node_tested.yaml',
              report: 'node_tested.report.json',
              total: 1,
              ok: 1,
              bypassed: 0,
              engine: 'tcp',
              sha256: await hashFile(yamlFile),
              reportSha256: hashText('{"ok":1}\n'),
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    mockDownloads();

    const text = await genMihomo.genClashCfg({
      configPath,
      source: 'custom',
      useTested: true,
      miCfg: path.join(dir, 'generated.yaml'),
    });
    const cfg = load(text) as { proxies: Array<{ name: string }> };
    expect(cfg.proxies.map((p) => p.name)).toContain('node|tested1');
    expect(
      (axios.get as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[0]
      )
    ).not.toContain('https://example.com/node.yaml');
  });

  it('testBeforeGenerate=true 先调用测速 runner 再读取新 manifest', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir);
    const rawConfig = load(await readFile(configPath, 'utf8'));
    const testedDir = path.join(dir, 'outputs', 'custom', 'tested');
    mockDownloads();
    const runner = vi.fn(async () => {
      await mkdir(testedDir, { recursive: true });
      const yamlFile = path.join(testedDir, 'node_tested.yaml');
      const reportFile = path.join(testedDir, 'node_tested.report.json');
      await writeFile(yamlFile, nodeYaml('runner1'), 'utf8');
      await writeFile(reportFile, '{"ok":1}\n', 'utf8');
      await writeFile(
        path.join(testedDir, '.manifest.json'),
        JSON.stringify(
          {
            version: 1,
            source: 'custom',
            epoch: 1,
            generatedAt: new Date().toISOString(),
            providersHash: mihomoSources.providersHash(
              (rawConfig as { providers: unknown[] }).providers
            ),
            testHash: mihomoSources.testConfigHash(rawConfig, dir),
            files: [
              {
                key: 'node',
                yaml: 'node_tested.yaml',
                report: 'node_tested.report.json',
                total: 1,
                ok: 1,
                bypassed: 0,
                engine: 'tcp',
                sha256: await hashFile(yamlFile),
                reportSha256: hashText('{"ok":1}\n'),
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );
    });

    const text = await genMihomo.genClashCfg({
      configPath,
      source: 'custom',
      useTested: true,
      testBeforeGenerate: true,
      pipelineRunner: runner,
      miCfg: path.join(dir, 'generated.yaml'),
    });
    const cfg = load(text) as { proxies: Array<{ name: string }> };

    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner).toHaveBeenCalledWith({
      config: configPath,
      source: 'custom',
    });
    expect(cfg.proxies.map((p) => p.name)).toContain('node|runner1');
  });

  it('测速被其他进程占用缓存锁时复用已有 tested 快照', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir, 'updateInterval: 0\n');
    const rawConfig = load(await readFile(configPath, 'utf8'));
    const testedDir = path.join(dir, 'outputs', 'custom', 'tested');
    const yamlFile = path.join(testedDir, 'node_tested.yaml');
    const reportFile = path.join(testedDir, 'node_tested.report.json');
    await mkdir(testedDir, { recursive: true });
    await writeFile(yamlFile, nodeYaml('cached1'), 'utf8');
    await writeFile(reportFile, '{"ok":1}\n', 'utf8');
    await writeFile(
      path.join(testedDir, '.manifest.json'),
      JSON.stringify(
        {
          version: 1,
          source: 'custom',
          epoch: 1,
          generatedAt: new Date(Date.now() - 3_600_000).toISOString(),
          providersHash: mihomoSources.providersHash(
            (rawConfig as { providers: unknown[] }).providers
          ),
          testHash: mihomoSources.testConfigHash(rawConfig, dir),
          files: [
            {
              key: 'node',
              yaml: 'node_tested.yaml',
              report: 'node_tested.report.json',
              total: 1,
              ok: 1,
              bypassed: 0,
              engine: 'tcp',
              sha256: await hashFile(yamlFile),
              reportSha256: hashText('{"ok":1}\n'),
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    mockDownloads();
    const runner = vi.fn(async () => {
      throw Object.assign(new Error('等待缓存锁超时'), {
        code: 'ELOCKTIMEOUT',
      });
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const text = await genMihomo.genClashCfg({
      configPath,
      source: 'custom',
      useTested: true,
      testBeforeGenerate: true,
      pipelineRunner: runner,
      miCfg: path.join(dir, 'generated.yaml'),
    });

    const cfg = load(text) as { proxies: Array<{ name: string }> };
    expect(runner).toHaveBeenCalledTimes(1);
    expect(cfg.proxies.map((p) => p.name)).toContain('node|cached1');
    expect(warn.mock.calls.flat().join('\n')).toContain('复用已有 tested 快照');
    warn.mockRestore();
  });

  it('非缓存锁错误仍然向上抛出', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir, 'updateInterval: 0\n');
    mockDownloads();
    const runner = vi.fn(async () => {
      throw new Error('mihomo 启动失败');
    });

    await expect(
      genMihomo.genClashCfg({
        configPath,
        source: 'custom',
        useTested: true,
        testBeforeGenerate: true,
        pipelineRunner: runner,
        miCfg: path.join(dir, 'generated.yaml'),
      })
    ).rejects.toThrow('mihomo 启动失败');
  });
});

describe('genMihomo method 2', () => {
  it('useTested=false 生成 http provider，useTested=true 复制 tested 文件', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(
      dir,
      `templates:
  - name: test-template
    url: https://example.com/template.yaml
    providersAnchorUrl: PU
    providersAnchorFile: PF
    providersDir: proxy_providers
    interval: 3600
templateset: 1
`
    );
    await writeFile(
      path.join(dir, 'jd.yaml'),
      '- name: jd\n  type: yaml\n  url: [https://example.com/jd.yaml]\n',
      'utf8'
    );
    mockDownloads();

    const httpText = await genMihomo.genClashCfg({
      configPath,
      source: 'jiedian',
      method: 2,
      useTested: false,
      miCfg: path.join(dir, 'http.yaml'),
    });
    expect(httpText).toContain('url: https://example.com/jd.yaml');

    const testedDir = path.join(dir, 'outputs', 'jiedian', 'tested');
    await mkdir(testedDir, { recursive: true });
    const yamlFile = path.join(testedDir, 'jd_tested.yaml');
    const reportFile = path.join(testedDir, 'jd_tested.report.json');
    await writeFile(yamlFile, nodeYaml('jd-tested'), 'utf8');
    await writeFile(reportFile, '{"ok":1}\n', 'utf8');
    const rawConfig = load(await readFile(configPath, 'utf8'));
    const jdProviders = [
      {
        name: 'jd',
        type: 'yaml',
        mode: 'normal',
        url: ['https://example.com/jd.yaml'],
      },
    ];
    await writeFile(
      path.join(testedDir, '.manifest.json'),
      JSON.stringify(
        {
          version: 1,
          source: 'jiedian',
          epoch: 1,
          generatedAt: new Date().toISOString(),
          providersHash: mihomoSources.providersHash(jdProviders),
          testHash: mihomoSources.testConfigHash(rawConfig, dir),
          files: [
            {
              key: 'jd',
              yaml: 'jd_tested.yaml',
              report: 'jd_tested.report.json',
              total: 1,
              ok: 1,
              bypassed: 0,
              engine: 'tcp',
              sha256: await hashFile(yamlFile),
              reportSha256: hashText('{"ok":1}\n'),
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );

    const testedText = await genMihomo.genClashCfg({
      configPath,
      source: 'jiedian',
      method: 2,
      useTested: true,
      miCfg: path.join(dir, 'tested.yaml'),
    });
    expect(testedText).toContain('<<: *PF');
    expect(testedText).toContain('path: proxy_providers/tested/jd_tested.yaml');
    expect(
      await readFile(
        path.join(dir, 'proxy_providers', 'tested', 'jd_tested.yaml'),
        'utf8'
      )
    ).toContain('jd-tested');
  });
});

describe('genMihomo github proxy resolver', () => {
  const templateExtra = `templates:
  - name: test-template
    url: https://gh-proxy.org/https://example.com/template.yaml
    providersAnchorUrl: PU
    providersAnchorFile: PF
    providersDir: proxy_providers
    interval: 3600
templateset: 1
`;

  // method 2 的模板下载带 useCache=true（1 天），用例前清掉缓存才能观测到实际请求 URL
  beforeEach(async () => {
    await rm(templateFile, { force: true });
  });

  it('method 2 使用中间件排序结果替换默认代理', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir, templateExtra);
    await writeFile(
      path.join(dir, 'jd.yaml'),
      '- name: jd\n  type: yaml\n  url: [https://example.com/jd.yaml]\n',
      'utf8'
    );
    mockDownloads();
    const downloaded: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      downloaded.push(url);
      if (url === 'https://example.com/jd.yaml') return { data: nodeYaml('jd1') };
      if (url === 'https://fast-proxy.example/https://example.com/template.yaml') {
        return {
          data: `proxy-providers:
  PF: &PF { type: file, interval: 3600 }
  PU: &PU { type: http, interval: 3600 }
  old:
    <<: *PU
    url: https://old.example/x
proxy-groups:
  - name: PROXY
    type: select
    proxies: [old]
rules: []
`,
        };
      }
      throw new Error(`unexpected download: ${url}`);
    });

    const resolverCalls: string[] = [];
    const text = await genMihomo.genClashCfg({
      configPath,
      source: 'jiedian',
      method: 2,
      useTested: false,
      miCfg: path.join(dir, 'http.yaml'),
      githubProxyResolver: async (p: string) => {
        resolverCalls.push(p);
        return 'https://fast-proxy.example';
      },
    });

    // 解析器收到的是 config.yaml 路径
    expect(resolverCalls).toEqual([configPath]);
    // 模板下载走了中间件给出的代理前缀
    expect(downloaded).toContain(
      'https://fast-proxy.example/https://example.com/template.yaml'
    );
    expect(text).toContain('url: https://example.com/jd.yaml');
    expect(githubProxyMock.getFastestProxy).not.toHaveBeenCalled();
  });

  it('解析器失败时回退 defaultProxy', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir, templateExtra);
    await writeFile(
      path.join(dir, 'jd.yaml'),
      '- name: jd\n  type: yaml\n  url: [https://example.com/jd.yaml]\n',
      'utf8'
    );
    const downloaded: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      downloaded.push(url);
      if (url === 'https://example.com/jd.yaml') return { data: nodeYaml('jd1') };
      if (url === 'https://gh-proxy.org/https://example.com/template.yaml') {
        return {
          data: `proxy-providers:
  PF: &PF { type: file, interval: 3600 }
  PU: &PU { type: http, interval: 3600 }
  old:
    <<: *PU
    url: https://old.example/x
proxy-groups:
  - name: PROXY
    type: select
    proxies: [old]
rules: []
`,
        };
      }
      throw new Error(`unexpected download: ${url}`);
    });

    const text = await genMihomo.genClashCfg({
      configPath,
      source: 'jiedian',
      method: 2,
      useTested: false,
      miCfg: path.join(dir, 'http.yaml'),
      githubProxyResolver: async () => {
        throw new Error('middleware down');
      },
    });

    expect(downloaded).toContain(
      'https://gh-proxy.org/https://example.com/template.yaml'
    );
    expect(text).toContain('url: https://example.com/jd.yaml');
  });

  it('解析器返回 null（无可用候选）时回退 defaultProxy', async () => {
    const dir = await tempDir();
    const configPath = await writeBaseConfig(dir, templateExtra);
    await writeFile(
      path.join(dir, 'jd.yaml'),
      '- name: jd\n  type: yaml\n  url: [https://example.com/jd.yaml]\n',
      'utf8'
    );
    const downloaded: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      downloaded.push(url);
      if (url === 'https://example.com/jd.yaml') return { data: nodeYaml('jd1') };
      if (url === 'https://gh-proxy.org/https://example.com/template.yaml') {
        return {
          data: `proxy-providers:
  PF: &PF { type: file, interval: 3600 }
  PU: &PU { type: http, interval: 3600 }
  old:
    <<: *PU
    url: https://old.example/x
proxy-groups:
  - name: PROXY
    type: select
    proxies: [old]
rules: []
`,
        };
      }
      throw new Error(`unexpected download: ${url}`);
    });

    await genMihomo.genClashCfg({
      configPath,
      source: 'jiedian',
      method: 2,
      useTested: false,
      miCfg: path.join(dir, 'http.yaml'),
      githubProxyResolver: async () => null,
    });

    expect(downloaded).toContain(
      'https://gh-proxy.org/https://example.com/template.yaml'
    );
  });
});
