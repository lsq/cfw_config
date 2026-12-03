import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load } from 'js-yaml';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { hashFile, hashText } from '../src/tester/manifest';

const require = createRequire(import.meta.url);
const Module = require('node:module') as {
  _extensions: Record<
    string,
    (
      module: { _compile(code: string, filename: string): void },
      filename: string
    ) => void
  >;
};
const projectRoot = path.resolve(__dirname, '..');
const defaultJsLoader = Module._extensions['.js'];
const cjsLoader = (
  module: { _compile(code: string, filename: string): void },
  filename: string
): void => {
  const isProjectCjs =
    filename.startsWith(projectRoot) &&
    !filename.includes(`${path.sep}node_modules${path.sep}`) &&
    !filename.includes(`${path.sep}src${path.sep}`) &&
    !filename.includes(`${path.sep}tests${path.sep}`);
  if (isProjectCjs) {
    module._compile(readFileSync(filename, 'utf8'), filename);
    return;
  }
  defaultJsLoader(module, filename);
};
Module._extensions['.js'] = cjsLoader;
const axios = require('axios') as {
  get: (url: string, options?: unknown) => Promise<{ data: string }>;
};
const githubProxy = require('../githubProxy') as {
  getFastestProxy: () => Promise<{ success: boolean; source: string }>;
};
githubProxy.getFastestProxy = async () => ({
  success: true,
  source: 'https://fast-proxy.example',
});
const genMihomo = require('../genMihomo') as {
  genClashCfg(options: Record<string, unknown>): Promise<string>;
};
Module._extensions['.js'] = defaultJsLoader;
const mihomoSources = require('../mihomo-sources.cjs') as {
  providersHash(providers: unknown[]): string;
  testConfigHash(config: unknown, dir?: string): string;
};

const dirs: string[] = [];
const templateFile = path.join(
  __dirname,
  '..',
  'downloads',
  'test-template_template.yaml'
);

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
    expect(await readFile(out, 'utf8')).toBe(text);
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
