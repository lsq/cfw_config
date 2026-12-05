import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_INCREMENTAL, type Config } from '../src/config/schema';
import { readNodpMeta } from '../src/dedupe/meta';
import { dedupeProviders } from '../src/dedupe/stage';
import { readProxyFile, writeProxyFile } from '../src/output';
import type { ClashProxy } from '../src/types';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'dedupe-stage-'));
  dirs.push(dir);
  return dir;
}

function makeConfig(
  dir: string,
  providers: Config['providers'],
  groupBy: Config['group']['by'] = 'provider'
): Config {
  return {
    githubProxyConfig: path.join(dir, 'githubProxy.yaml'),
    downloadDir: path.join(dir, 'download'),
    outputDir: path.join(dir, 'output'),
    downloadUpdateInterval: 0,
    updateInterval: 0,
    providers,
    sources: {},
    incremental: DEFAULT_INCREMENTAL,
    group: { by: groupBy },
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

async function writeProvider(
  config: Config,
  fileName: string,
  proxies: ClashProxy[]
): Promise<void> {
  await writeProxyFile(path.join(config.downloadDir, fileName), proxies);
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('dedupeProviders provider mode', () => {
  it('unused 下载文件不进入去重/分组；skipTest 参与去重并写入元数据', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, [
      {
        name: 'first',
        type: 'yaml',
        mode: 'normal',
        url: ['https://example.com/a.yaml'],
      },
      {
        name: 'skipped',
        type: 'yaml',
        mode: 'skipTest',
        url: ['https://example.com/s.yaml'],
      },
      {
        name: 'unused',
        type: 'yaml',
        mode: 'unused',
        url: ['https://example.com/u.yaml'],
      },
    ]);

    await writeProvider(config, 'first_a.yaml', [
      proxy('shared', 1001),
      proxy('first-only', 1002),
    ]);
    await writeProvider(config, 'skipped_s.yaml', [
      proxy('shared', 1001),
      proxy('skip-only', 1003),
    ]);
    await writeProvider(config, 'unused_u.yaml', [proxy('unused-only', 1004)]);

    const summary = await dedupeProviders(config);

    expect(summary).toMatchObject({
      total: 4,
      unique: 3,
      duplicates: 1,
      unusedProviders: 1,
      skipTestNodes: 1,
    });
    expect(summary.files.map((file) => file.key)).toEqual(['first', 'skipped']);

    const first = await readProxyFile(
      path.join(config.outputDir, 'nodp', 'first_nodp.yaml')
    );
    expect(first.map((item) => item.name)).toEqual(['shared', 'first-only']);

    const skipped = await readProxyFile(
      path.join(config.outputDir, 'nodp', 'skipped_nodp.yaml')
    );
    expect(skipped.map((item) => item.name)).toEqual(['skip-only']);

    const meta = await readNodpMeta(path.join(config.outputDir, 'nodp'));
    expect(meta.first).toEqual({
      shared: 'first',
      'first-only': 'first',
    });
    expect(meta.skipped).toEqual({ 'skip-only': 'skipped' });
    await expect(
      readFile(path.join(config.outputDir, 'nodp', 'unused_nodp.yaml'), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('重复节点按配置顺序保留先出现的 provider', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir, [
      {
        name: 'skipped',
        type: 'yaml',
        mode: 'skipTest',
        url: ['https://example.com/s.yaml'],
      },
      {
        name: 'normal',
        type: 'yaml',
        mode: 'normal',
        url: ['https://example.com/n.yaml'],
      },
    ]);
    await writeProvider(config, 'skipped_s.yaml', [proxy('shared', 1001)]);
    await writeProvider(config, 'normal_n.yaml', [proxy('shared', 1001)]);

    const summary = await dedupeProviders(config);
    const meta = await readNodpMeta(path.join(config.outputDir, 'nodp'));

    expect(summary.files.map((file) => file.key)).toEqual(['skipped']);
    expect(meta.skipped).toEqual({ shared: 'skipped' });
  });

  it('按 region/type 分组时元数据仍记录每个节点的来源 provider', async () => {
    const dir = await tempDir();
    const config = makeConfig(
      dir,
      [
        {
          name: 'a',
          type: 'yaml',
          mode: 'normal',
          url: ['https://example.com/a.yaml'],
        },
        {
          name: 'b',
          type: 'yaml',
          mode: 'skipTest',
          url: ['https://example.com/b.yaml'],
        },
      ],
      'type'
    );
    await writeProvider(config, 'a_a.yaml', [
      { ...proxy('a-ss', 1001), type: 'ss' },
      { ...proxy('a-vmess', 1002), type: 'vmess', uuid: 'u' },
    ]);
    await writeProvider(config, 'b_b.yaml', [
      { ...proxy('b-ss', 1003), type: 'ss' },
    ]);

    await dedupeProviders(config);
    const meta = await readNodpMeta(path.join(config.outputDir, 'nodp'));

    expect(meta.ss).toEqual({ 'a-ss': 'a', 'b-ss': 'b' });
    expect(meta.vmess).toEqual({ 'a-vmess': 'a' });
  });
});
