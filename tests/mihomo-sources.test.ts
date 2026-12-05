import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/load';
import { providersHash, testConfigHash } from '../src/tester/manifest';
import * as sources from '../mihomo-sources.js';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mihomo-sources-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

const yamlText = `downloadDir: ./downloads
outputDir: ./outputs
downloadUpdateInterval: 0
updateInterval: 60000
providers:
  - name: main
    type: yaml
    main: true
    url: [https://example.com/main.yaml]
  - name: node
    type: yaml
    mode: skipTest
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
test:
  engine: mihomo
  mihomoPath: ./downloads/mihomo.exe
  mihomoPaths:
    windows: [./downloads/mihomo.exe]
    linux: []
  url: https://example.com/204
  timeout: 5000
  concurrency: 50
group:
  by: provider
`;

describe('mihomo-sources.js', () => {
  it('TS 与 ESM 的 providers/test hash 一致', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'config.yaml');
    await writeFile(file, yamlText, 'utf8');
    const raw = load(yamlText) as Record<string, unknown>;
    const tsConfig = await loadConfig(file);

    expect(sources.providersHash(tsConfig.providers)).toBe(
      sources.providersHash(raw.providers as unknown[])
    );
    expect(sources.providersHash(tsConfig.providers)).toBe(
      providersHash(tsConfig.providers)
    );
    expect(sources.testConfigHash(raw, dir)).toBe(testConfigHash(tsConfig));
  });

  it('解析 custom/flClashNode/file 来源并隔离输出目录', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'config.yaml');
    await writeFile(file, yamlText, 'utf8');
    await writeFile(
      path.join(dir, 'jd.yaml'),
      '- name: jd\n  type: yaml\n  url: [https://example.com/jd.yaml]\n',
      'utf8'
    );
    await writeFile(
      path.join(dir, 'generate.mjs'),
      `export async function generateProviders() {
  return [{ name: 'fl0', type: 'yaml', url: ['https://example.com/fl0.yaml'] }];
}
`,
      'utf8'
    );
    const config = load(yamlText);

    const custom = await sources.resolveMihomoSource({
      config,
      configPath: file,
      sourceId: 'custom',
    });
    const flclash = await sources.resolveMihomoSource({
      config,
      configPath: file,
      sourceId: 'flClashNode',
    });
    const jiedian = await sources.resolveMihomoSource({
      config,
      configPath: file,
      sourceId: 'jiedian',
    });

    expect(custom.outputDir).toBe(path.join(dir, 'outputs', 'custom'));
    expect(flclash.outputDir).toBe(path.join(dir, 'outputs', 'flClashNode'));
    expect(jiedian.outputDir).toBe(path.join(dir, 'outputs', 'jiedian'));
    expect(flclash.providers.map((p) => p.name)).toEqual(['fl0']);
    expect(jiedian.providers.map((p) => p.name)).toEqual(['jd']);
    expect(custom.downloadDir).toBe(path.join(dir, 'downloads'));
    expect(flclash.downloadDir).toBe(path.join(dir, 'downloads'));
  });

  it('解析 module 来源并校验生成结果', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'config.yaml');
    await writeFile(file, yamlText, 'utf8');
    await writeFile(
      path.join(dir, 'generate.mjs'),
      `export async function generateProviders() {
  return [
    { name: 'generated', type: 'base64', url: ['https://example.com/generated.txt'] },
  ];
}
`,
      'utf8'
    );

    const source = await sources.resolveMihomoSource({
      config: load(yamlText),
      configPath: file,
      sourceId: 'generated',
    });

    expect(source.providers).toEqual([
      {
        name: 'generated',
        type: 'base64',
        url: ['https://example.com/generated.txt'],
        mode: 'normal',
      },
    ]);
    expect(source.outputDir).toBe(path.join(dir, 'outputs', 'generated'));
  });

  it('normalizeProviders 校验空数组、重复名、非法 mode', () => {
    expect(() => sources.normalizeProviders([], 'x')).toThrow(/非空数组/);
    expect(() =>
      sources.normalizeProviders(
        [
          { name: 'a', type: 'yaml', url: ['https://example.com/a'] },
          { name: 'a', type: 'yaml', url: ['https://example.com/b'] },
        ],
        'x'
      )
    ).toThrow(/重复/);
    expect(() =>
      sources.normalizeProviders(
        [
          {
            name: 'a',
            type: 'yaml',
            url: ['https://example.com/a'],
            mode: 'bad',
          },
        ],
        'x'
      )
    ).toThrow(/mode/);
  });

  it('空 tested snapshot 不算新鲜', () => {
    const expected = {
      source: 'custom',
      providersHash: 'p',
      testHash: 't',
    };
    expect(
      sources.isSnapshotFresh(
        {
          manifest: {
            source: 'custom',
            providersHash: 'p',
            testHash: 't',
            generatedAt: new Date().toISOString(),
          },
          files: [],
        },
        expected,
        60_000
      )
    ).toBe(false);
  });
});
