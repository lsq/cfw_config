import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import { ConfigSchema } from '../src/config/schema';
import { loadProvidersFile, resolveProviderSource } from '../src/sources';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'sources-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

const providers = [
  {
    name: 'main',
    type: 'yaml' as const,
    main: true,
    url: ['https://example.com/main.yaml'],
  },
  {
    name: 'node',
    type: 'yaml' as const,
    mode: 'normal' as const,
    url: ['https://example.com/node.yaml'],
  },
];

describe('ConfigSchema sources', () => {
  it('sources 默认空对象，useTested 只接受 boolean', () => {
    const cfg = ConfigSchema.parse({ providers });
    expect(cfg.sources).toEqual({});
    expect(() =>
      ConfigSchema.parse({
        providers,
        sources: { custom: { type: 'config', useTested: 'auto' } },
      })
    ).toThrow();
  });

  it('type: file 必须配置 providersFile', () => {
    expect(() =>
      ConfigSchema.parse({
        providers,
        sources: { jiedian: { type: 'file' } },
      })
    ).toThrow(/providersFile/);
  });

  it('不再接受已移除的 flclash 类型', () => {
    expect(() =>
      ConfigSchema.parse({
        providers,
        sources: { flClashNode: { type: 'flclash' } },
      })
    ).toThrow();
  });

  it('type: module 必须配置 module/export，且 module 只能是本地路径', () => {
    expect(() =>
      ConfigSchema.parse({
        providers,
        sources: { generated: { type: 'module' } },
      })
    ).toThrow(/module/);
    expect(() =>
      ConfigSchema.parse({
        providers,
        sources: {
          generated: {
            type: 'module',
            module: 'https://example.com/gen.mjs',
            export: 'generateProviders',
          },
        },
      })
    ).toThrow(/本地文件路径/);
  });

  it('加载配置时解析 providersFile、mainConfig 与 module', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'config.yaml');
    await writeFile(
      file,
      `providers:
  - name: main
    type: yaml
    main: true
    url: [https://example.com/main.yaml]
sources:
  jiedian:
    type: file
    providersFile: ./jd.yaml
    mainConfig: ./main.yaml
  generated:
    type: module
    module: ./generate.mjs
    export: generateProviders
`,
      'utf8'
    );

    const cfg = await loadConfig(file);
    expect(cfg.sources.jiedian?.providersFile).toBe(path.join(dir, 'jd.yaml'));
    expect(cfg.sources.jiedian?.mainConfig).toBe(path.join(dir, 'main.yaml'));
    expect(cfg.sources.generated?.module).toBe(path.join(dir, 'generate.mjs'));
    expect(cfg.providers[0]?.main).toBe(true);
  });
});

describe('resolveProviderSource', () => {
  async function configFor(dir: string): Promise<string> {
    const file = path.join(dir, 'config.yaml');
    await writeFile(
      file,
      `downloadDir: ./downloads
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
  flClashNode:
    type: module
    module: ./generate.mjs
    export: generateProviders
  jiedian:
    type: file
    providersFile: ./jd.yaml
  generated:
    type: module
    module: ./generate.mjs
    export: generateProviders
`,
      'utf8'
    );
    return file;
  }

  it('custom 使用 providers，并输出到 outputs/custom', async () => {
    const dir = await tempDir();
    const cfg = await loadConfig(await configFor(dir));
    const source = await resolveProviderSource(cfg, 'custom');

    expect(source.providers.map((p) => p.name)).toEqual(['main', 'node']);
    expect(source.mainProviders.map((p) => p.name)).toEqual(['main']);
    expect(source.config.outputDir).toBe(path.join(dir, 'outputs', 'custom'));
    expect(source.config.downloadDir).toBe(path.join(dir, 'downloads'));
  });

  it('未配置 custom 时使用隐式 custom', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'config.yaml');
    await writeFile(
      file,
      `providers:
  - name: node
    type: yaml
    url: [https://example.com/node.yaml]
`,
      'utf8'
    );
    const source = await resolveProviderSource(await loadConfig(file));
    expect(source.id).toBe('custom');
    expect(source.setting.type).toBe('config');
  });

  it('flClashNode 通过 module 生成 provider', async () => {
    const dir = await tempDir();
    await writeFile(
      path.join(dir, 'generate.mjs'),
      `export async function generateProviders() {
  return [{ name: 'fl0', type: 'yaml', url: ['https://example.com/fl0.yaml'] }];
}
`,
      'utf8'
    );
    const cfg = await loadConfig(await configFor(dir));
    const source = await resolveProviderSource(cfg, 'flClashNode');

    expect(source.providers).toEqual([
      {
        name: 'fl0',
        type: 'yaml',
        url: ['https://example.com/fl0.yaml'],
        mode: 'normal',
      },
    ]);
    expect(source.config.outputDir).toBe(
      path.join(dir, 'outputs', 'flClashNode')
    );
  });

  it('jiedian 读取合法 providers 文件', async () => {
    const dir = await tempDir();
    await writeFile(
      path.join(dir, 'jd.yaml'),
      `- name: jd
  type: base64
  url: [https://example.com/jd.txt]
`,
      'utf8'
    );
    const cfg = await loadConfig(await configFor(dir));
    const source = await resolveProviderSource(cfg, 'jiedian');

    expect(source.providers.map((p) => p.name)).toEqual(['jd']);
    expect(source.providers[0]?.mode).toBe('normal');
    expect(source.config.outputDir).toBe(path.join(dir, 'outputs', 'jiedian'));
  });

  it('module 动态导入导出函数并校验 providers', async () => {
    const dir = await tempDir();
    await writeFile(
      path.join(dir, 'generate.mjs'),
      `export async function generateProviders() {
  return [
    { name: 'generated', type: 'yaml', url: ['https://example.com/generated.yaml'] },
  ];
}
`,
      'utf8'
    );
    const cfg = await loadConfig(await configFor(dir));
    const source = await resolveProviderSource(cfg, 'generated');

    expect(source.providers).toEqual([
      {
        name: 'generated',
        type: 'yaml',
        url: ['https://example.com/generated.yaml'],
        mode: 'normal',
      },
    ]);
    expect(source.config.outputDir).toBe(
      path.join(dir, 'outputs', 'generated')
    );
  });

  it('module 未导出函数时给出明确错误', async () => {
    const dir = await tempDir();
    await writeFile(
      path.join(dir, 'generate.mjs'),
      'export const generateProviders = 1;\n',
      'utf8'
    );
    const cfg = await loadConfig(await configFor(dir));

    await expect(resolveProviderSource(cfg, 'generated')).rejects.toThrow(
      /未导出函数/
    );
  });

  it('module 返回非法 providers 时校验失败', async () => {
    const dir = await tempDir();
    await writeFile(
      path.join(dir, 'generate.mjs'),
      `export async function generateProviders() {
  return [{ name: 'bad', type: 'unknown', url: ['https://example.com/bad'] }];
}
`,
      'utf8'
    );
    const cfg = await loadConfig(await configFor(dir));

    await expect(resolveProviderSource(cfg, 'generated')).rejects.toThrow(
      /providers 生成结果校验失败/
    );
  });

  it('jiedian 非法或空数组时给出明确错误', async () => {
    const dir = await tempDir();
    const cfg = await loadConfig(await configFor(dir));
    const file = path.join(dir, 'jd.yaml');

    await writeFile(file, '[]\n', 'utf8');
    await expect(loadProvidersFile(file)).rejects.toThrow(/providers/);

    await writeFile(file, 'not: an-array\n', 'utf8');
    await expect(loadProvidersFile(file)).rejects.toThrow(/providers/);

    await writeFile(
      file,
      '- name: jd\n  type: nope\n  url: [https://example.com/a]\n',
      'utf8'
    );
    await expect(resolveProviderSource(cfg, 'jiedian')).rejects.toThrow(
      /providers 文件校验失败/
    );
  });

  it('未配置的来源报错', async () => {
    const dir = await tempDir();
    const cfg = await loadConfig(await configFor(dir));
    await expect(resolveProviderSource(cfg, 'missing')).rejects.toThrow(
      /未配置 source/
    );
  });
});
