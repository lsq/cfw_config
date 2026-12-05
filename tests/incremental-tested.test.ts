import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_INCREMENTAL, type Config } from '../src/config/schema';
import { runIncrementalTest } from '../src/incremental';
import { writeProxyFile } from '../src/output';
import type { ClashProxy } from '../src/types';
import { readTestedSnapshot } from '../mihomo-sources.js';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'incremental-tested-'));
  dirs.push(dir);
  return dir;
}

function proxy(
  name: string,
  port: number,
  overrides: Partial<ClashProxy> = {}
): ClashProxy {
  return {
    name,
    type: 'ss',
    server: 'node.example.com',
    port,
    cipher: 'aes-128-gcm',
    password: 'p',
    ...overrides,
  };
}

function makeConfig(dir: string): Config {
  return {
    githubProxyConfig: path.join(dir, 'githubProxy.yaml'),
    downloadDir: path.join(dir, 'downloads'),
    outputDir: path.join(dir, 'outputs', 'custom'),
    downloadUpdateInterval: 0,
    updateInterval: 0,
    providers: [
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
    sources: {},
    incremental: {
      ...DEFAULT_INCREMENTAL,
      l1: { ...DEFAULT_INCREMENTAL.l1, mode: 'off' },
    },
    group: { by: 'provider' },
    test: {
      engine: 'mihomo',
      mihomoPath: 'mihomo',
      mihomoPaths: { windows: [], linux: [] },
      url: 'https://test.example/204',
      timeout: 1000,
      concurrency: 2,
      cacheFingerprint: true,
    },
  };
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('runIncrementalTest', () => {
  it('写出的 tested 快照可被 CFW 读取，并保留 skipTest 节点', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    const nodpDir = path.join(config.outputDir, 'nodp');
    const testedDir = path.join(config.outputDir, 'tested');
    await writeProxyFile(path.join(nodpDir, 'a_nodp.yaml'), [
      proxy('a1', 1001),
      proxy('a2', 1002),
    ]);
    await writeProxyFile(path.join(nodpDir, 'b_nodp.yaml'), [
      proxy('b1', 2001),
    ]);
    await writeFile(
      path.join(nodpDir, '.nodp-meta.json'),
      JSON.stringify({
        version: 1,
        files: {
          a: { a1: 'a', a2: 'a' },
          b: { b1: 'b' },
        },
      }),
      'utf8'
    );

    const l2Test = vi.fn(async (proxies: readonly ClashProxy[]) =>
      proxies.map((_proxy, index) => ({ ok: true, latency: 10 + index }))
    );
    const summary = await runIncrementalTest({
      config,
      source: 'custom',
      now: 1000,
      lock: false,
      deps: {
        resolveMihomo: () => ({ binary: 'fake-mihomo' }),
        connect: async () => 5,
        l2Test,
        random: () => 0.5,
      },
    });

    expect(l2Test).toHaveBeenCalledTimes(1);
    expect(l2Test.mock.calls[0]?.[0].map((item) => item.name)).toEqual([
      'a1',
      'a2',
    ]);
    expect(summary.engine).toBe('mihomo');
    expect(summary.files.map((file) => file.key)).toEqual(['a', 'b']);
    expect(summary.files.find((file) => file.key === 'a')).toMatchObject({
      total: 2,
      ok: 2,
      bypassed: 0,
    });
    expect(summary.files.find((file) => file.key === 'b')).toMatchObject({
      total: 1,
      ok: 1,
      bypassed: 1,
    });

    const snapshot = await readTestedSnapshot(testedDir);
    expect(snapshot?.manifest.source).toBe('custom');
    const snapshotFiles = snapshot?.files as
      Array<{ key: string; proxies: Array<{ name: string }> }> | undefined;
    expect(snapshotFiles?.map((file) => file.key)).toEqual(['a', 'b']);
    expect(
      snapshotFiles
        ?.find((file) => file.key === 'a')
        ?.proxies.map((p) => p.name)
    ).toEqual(['a1', 'a2']);
    expect(
      snapshotFiles
        ?.find((file) => file.key === 'b')
        ?.proxies.map((p) => p.name)
    ).toEqual(['b1']);

    const report = JSON.parse(
      await readFile(path.join(testedDir, 'b_tested.report.json'), 'utf8')
    ) as {
      bypassed: number;
      availableFile: string;
      availableCount: number;
      results: Array<{
        fp?: string;
        provider?: string | null;
        mode?: string;
        available?: boolean;
        bypassed?: boolean;
        state?: { lastOk?: number | null };
      }>;
    };
    expect(report.bypassed).toBe(1);
    expect(report.availableFile).toBe(
      '../incremental/available/available.json'
    );
    expect(report.availableCount).toBe(3);
    expect(report.results[0]).toMatchObject({
      provider: 'b',
      mode: 'skipTest',
      available: true,
      bypassed: true,
    });
    expect(report.results[0]?.fp).toMatch(/^[0-9a-f]{40}$/);
    expect(report.results[0]?.state?.lastOk).toBeNull();
    expect(report.results[0]?.bypassed).toBe(true);
    await expect(
      readFile(path.join(testedDir, 'a_tested.yaml'), 'utf8')
    ).resolves.toContain('name: a1');

    const comparison = JSON.parse(
      await readFile(
        path.join(testedDir, 'incremental-comparison.json'),
        'utf8'
      )
    ) as {
      availableCount: number;
      testedOk: number;
      matched: number;
      missingFromTested: unknown[];
      extraInTested: unknown[];
    };
    expect(comparison).toMatchObject({
      availableCount: 3,
      testedOk: 3,
      matched: 3,
      missingFromTested: [],
      extraInTested: [],
    });
  });

  it('未到期的节点复用缓存，仍会写入 tested 结果', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    config.providers = config.providers.filter(
      (provider) => provider.name === 'a'
    );
    const nodpDir = path.join(config.outputDir, 'nodp');
    await writeProxyFile(path.join(nodpDir, 'a_nodp.yaml'), [
      proxy('a1', 1001),
    ]);
    await writeFile(
      path.join(nodpDir, '.nodp-meta.json'),
      JSON.stringify({ version: 1, files: { a: { a1: 'a' } } }),
      'utf8'
    );

    const l2Test = vi.fn(async () => [{ ok: true, latency: 20 }]);
    const deps = {
      resolveMihomo: () => ({ binary: 'fake-mihomo' }),
      connect: async () => 5,
      l2Test,
      random: () => 0.5,
    };
    await runIncrementalTest({
      config,
      source: 'custom',
      now: 1000,
      lock: false,
      deps,
    });
    const second = await runIncrementalTest({
      config,
      source: 'custom',
      now: 1001,
      lock: false,
      deps,
    });

    expect(l2Test).toHaveBeenCalledTimes(1);
    expect(second.files[0]).toMatchObject({ key: 'a', total: 1, ok: 1 });
    await expect(
      readFile(path.join(config.outputDir, 'tested', 'a_tested.yaml'), 'utf8')
    ).resolves.toContain('name: a1');
  });
});
