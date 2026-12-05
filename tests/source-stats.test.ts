import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dump } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../src/config/schema';
import { dedupeKey } from '../src/dedupe/key';
import { fingerprint } from '../src/incremental/fingerprint';
import {
  collectSourceStats,
  renderSourceStatsMarkdown,
} from '../src/stats/source';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'source-stats-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

const sharedA = {
  name: 'Shared-A',
  type: 'ss',
  server: '1.1.1.1',
  port: 443,
  cipher: 'aes-256-gcm',
  password: 'same',
};
const sharedB = { ...sharedA, name: 'Shared-B' };
const uniqueA = {
  name: 'Unique-A',
  type: 'vless',
  server: '2.2.2.2',
  port: 443,
  uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
};
const uniqueB = {
  name: 'Unique-B',
  type: 'trojan',
  server: '3.3.3.3',
  port: 443,
  password: 'b',
};

async function writeYaml(file: string, proxies: unknown[]): Promise<void> {
  await writeFile(file, dump({ proxies }, { lineWidth: -1 }), 'utf8');
}

function report(results: Record<string, unknown>[]): string {
  return `${JSON.stringify(
    {
      engine: 'mihomo',
      total: results.length,
      results,
    },
    null,
    2
  )}\n`;
}

async function setup(): Promise<{
  config: ReturnType<typeof ConfigSchema.parse>;
  dir: string;
}> {
  const dir = await tempDir();
  const downloadDir = path.join(dir, 'downloads');
  const outputDir = path.join(dir, 'outputs');
  const nodpDir = path.join(outputDir, 'demo', 'nodp');
  const testedDir = path.join(outputDir, 'demo', 'tested');
  await mkdir(downloadDir, { recursive: true });
  await mkdir(nodpDir, { recursive: true });
  await mkdir(testedDir, { recursive: true });

  const config = ConfigSchema.parse({
    downloadDir,
    outputDir,
    providers: [
      {
        name: 'a',
        type: 'yaml',
        url: ['https://example.com/a.yaml'],
      },
      {
        name: 'b',
        type: 'yaml',
        url: ['https://example.com/b.yaml'],
      },
    ],
    sources: {
      demo: { type: 'config' },
    },
  });

  await writeYaml(path.join(downloadDir, 'a_a.yaml'), [sharedA, uniqueA]);
  await writeYaml(path.join(downloadDir, 'b_b.yaml'), [sharedB, uniqueB]);

  await writeYaml(path.join(nodpDir, 'a_nodp.yaml'), [sharedA, uniqueA]);
  await writeYaml(path.join(nodpDir, 'b_nodp.yaml'), [uniqueB]);
  await writeFile(
    path.join(nodpDir, '.nodp-meta.json'),
    `${JSON.stringify(
      {
        version: 1,
        files: {
          a: { 'Shared-A': 'a', 'Unique-A': 'a' },
          b: { 'Unique-B': 'b' },
        },
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  await writeFile(
    path.join(testedDir, 'a_tested.report.json'),
    report([
      {
        name: 'Shared-A',
        type: 'ss',
        server: '1.1.1.1',
        port: 443,
        fp: fingerprint(sharedA),
        provider: 'a',
        mode: 'normal',
        ok: true,
        available: true,
        latency: 100,
        state: {
          testCnt: 4,
          okCnt: 3,
          failStreak: 0,
          delayEwma: 100,
          lastError: 'old timeout',
        },
      },
      {
        name: 'Unique-A',
        type: 'vless',
        server: '2.2.2.2',
        port: 443,
        fp: fingerprint(uniqueA),
        provider: 'a',
        mode: 'normal',
        ok: false,
        available: false,
        error: 'timeout',
        state: {
          testCnt: 2,
          okCnt: 0,
          failStreak: 2,
          delayEwma: null,
          lastError: 'timeout',
        },
      },
    ]),
    'utf8'
  );
  await writeFile(
    path.join(testedDir, 'b_tested.report.json'),
    report([
      {
        name: 'Unique-B',
        type: 'trojan',
        server: '3.3.3.3',
        port: 443,
        fp: fingerprint(uniqueB),
        provider: 'b',
        mode: 'normal',
        ok: true,
        available: true,
        latency: 200,
        state: {
          testCnt: 2,
          okCnt: 2,
          failStreak: 0,
          delayEwma: 200,
        },
      },
    ]),
    'utf8'
  );

  return { config, dir };
}

describe('collectSourceStats', () => {
  it('统计源内去重、全局保留、独有和通过率', async () => {
    const { config } = await setup();
    expect(dedupeKey(sharedA)).toBe(dedupeKey(sharedB));

    const result = await collectSourceStats({
      config,
      source: 'demo',
    });

    expect(result.rawComplete).toBe(true);
    expect(result.providers.map((provider) => provider.name)).toEqual([
      'a',
      'b',
    ]);
    expect(result.providers[0]).toMatchObject({
      name: 'a',
      raw: 2,
      sourceUnique: 2,
      deduped: 2,
      onlyInProvider: 1,
      tested: 2,
      passed: 1,
      failed: 1,
      skipped: 0,
      bypassed: 0,
      untested: 0,
      passRate: 0.5,
      coverage: 1,
    });
    expect(result.providers[1]).toMatchObject({
      name: 'b',
      raw: 2,
      sourceUnique: 2,
      deduped: 1,
      onlyInProvider: 1,
      tested: 1,
      passed: 1,
      failed: 0,
      passRate: 1,
      coverage: 1,
    });
    expect(result.totals).toMatchObject({
      raw: 4,
      sourceUnique: 4,
      deduped: 3,
      onlyInProvider: 2,
      tested: 3,
      passed: 2,
      failed: 1,
    });
    expect(result.totals.passRate).toBeCloseTo(2 / 3);
  });

  it('指定 provider 时输出延迟和稳定性明细', async () => {
    const { config } = await setup();
    const result = await collectSourceStats({
      config,
      source: 'demo',
      provider: 'a',
      detailLimit: 10,
    });

    expect(result.detail).toMatchObject({
      provider: 'a',
      total: 2,
      shown: 2,
      truncated: false,
    });
    const nodes = result.detail?.nodes ?? [];
    expect(nodes.map((node) => node.name)).toEqual(['Shared-A', 'Unique-A']);
    expect(nodes[0]).toMatchObject({
      status: 'ok',
      latencyMs: 100,
      stability: 0.75,
      testCount: 4,
      okCount: 3,
      failStreak: 0,
    });
    expect(nodes[1]).toMatchObject({
      status: 'failed',
      latencyMs: null,
      stability: 0,
      testCount: 2,
      okCount: 0,
      failStreak: 2,
      lastError: 'timeout',
    });

    const limited = await collectSourceStats({
      config,
      source: 'demo',
      provider: 'a',
      detailLimit: 1,
    });
    expect(limited.detail).toMatchObject({
      total: 2,
      shown: 1,
      truncated: true,
    });
  });

  it('下载文件缺失时标记不完整，不把独有数量当成精确值', async () => {
    const { config, dir } = await setup();
    await unlink(path.join(dir, 'downloads', 'b_b.yaml'));

    const result = await collectSourceStats({
      config,
      source: 'demo',
    });

    expect(result.rawComplete).toBe(false);
    expect(result.totals.onlyInProvider).toBeNull();
    expect(result.providers[0].onlyInProvider).toBeNull();
    expect(result.providers[1].sourceUnique).toBeNull();
    expect(
      result.warnings.some((warning) => warning.includes('b_b.yaml'))
    ).toBe(true);
  });

  it('渲染 Markdown 包含统计表和稳定性', async () => {
    const { config } = await setup();
    const result = await collectSourceStats({
      config,
      source: 'demo',
      provider: 'a',
    });
    const markdown = renderSourceStatsMarkdown(result);
    expect(markdown).toContain('| Provider | Mode |');
    expect(markdown).toContain('| a | normal | 2 | 2 | 2 | 1 | 2 | 1 |');
    expect(markdown).toContain('75.0% (3/4)');
    expect(markdown).toContain('## a 节点明细（2/2）');
  });

  it('写入测试 report 的 fp 与 nodp 节点一致', async () => {
    const { config, dir } = await setup();
    const text = await readFile(
      path.join(dir, 'outputs', 'demo', 'tested', 'a_tested.report.json'),
      'utf8'
    );
    expect(text).toContain(fingerprint(sharedA));
  });
});
