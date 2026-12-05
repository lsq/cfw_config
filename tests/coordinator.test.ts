import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_INCREMENTAL, type Config } from '../src/config/schema';
import type { TestSummary } from '../src/tester';
import {
  cancelSourceTest,
  clearSourceTests,
  runSourceTest,
} from '../src/tester/coordinator';

const { runIncrementalTest } = vi.hoisted(() => ({
  runIncrementalTest: vi.fn(),
}));

vi.mock('../src/incremental/test', () => ({ runIncrementalTest }));

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'coordinator-'));
  dirs.push(dir);
  return dir;
}

function makeConfig(dir: string, provider = 'p'): Config {
  return {
    githubProxyConfig: path.join(dir, 'githubProxy.yaml'),
    downloadDir: path.join(dir, 'downloads'),
    outputDir: path.join(dir, 'outputs'),
    downloadUpdateInterval: 0,
    updateInterval: 60_000,
    providers: [
      {
        name: provider,
        type: 'yaml',
        mode: 'normal',
        url: [`https://example.com/${provider}.yaml`],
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
}

function summary(): TestSummary {
  return { engine: 'tcp', files: [] };
}

async function status(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await readFile(path.join(dir, 'outputs', '.test-status.json'), 'utf8')
  ) as Record<string, unknown>;
}

beforeEach(() => {
  runIncrementalTest.mockReset();
});

afterEach(async () => {
  clearSourceTests();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('runSourceTest coordinator', () => {
  it('同一来源相同 fingerprint 合并为一个任务', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runIncrementalTest.mockImplementation(async () => {
      await gate;
      return summary();
    });

    const first = runSourceTest(config, 'custom');
    const second = runSourceTest(config, 'custom');
    await vi.waitFor(() => expect(runIncrementalTest).toHaveBeenCalledTimes(1));
    release();
    await Promise.all([first, second]);

    expect(runIncrementalTest).toHaveBeenCalledTimes(1);
    expect(await status(dir)).toMatchObject({
      source: 'custom',
      state: 'succeeded',
      epoch: 1,
    });
  });

  it('同一来源不同 fingerprint 取消旧任务并运行新任务', async () => {
    const dir = await tempDir();
    const firstConfig = makeConfig(dir, 'a');
    const secondConfig = makeConfig(dir, 'b');
    let call = 0;

    runIncrementalTest.mockImplementation((options) => {
      call += 1;
      if (call === 1) {
        return new Promise<TestSummary>((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            const error = new Error('测速任务已取消');
            error.name = 'AbortError';
            reject(error);
          });
        });
      }
      return Promise.resolve(summary());
    });

    const first = runSourceTest(firstConfig, 'custom');
    const firstResult = first.catch((error: unknown) => error);
    await vi.waitFor(() => expect(runIncrementalTest).toHaveBeenCalledTimes(1));
    const second = await runSourceTest(secondConfig, 'custom');

    await expect(firstResult).resolves.toMatchObject({ name: 'AbortError' });
    expect(second).toEqual(summary());
    expect(runIncrementalTest).toHaveBeenCalledTimes(2);
    expect(await status(dir)).toMatchObject({
      source: 'custom',
      state: 'succeeded',
      epoch: 2,
    });
  });

  it('不同来源并行执行', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runIncrementalTest.mockImplementation(async () => {
      await gate;
      return summary();
    });

    const custom = runSourceTest(config, 'custom');
    const fl = runSourceTest(config, 'flClashNode');
    await vi.waitFor(() => expect(runIncrementalTest).toHaveBeenCalledTimes(2));
    release();
    await Promise.all([custom, fl]);
    expect(runIncrementalTest).toHaveBeenCalledTimes(2);
  });

  it('cancelSourceTest 会中止运行并写 canceled 状态', async () => {
    const dir = await tempDir();
    const config = makeConfig(dir);
    runIncrementalTest.mockImplementation(
      (options) =>
        new Promise<TestSummary>((_resolve, reject) => {
          options.signal.addEventListener('abort', () => {
            const error = new Error('测速任务已取消');
            error.name = 'AbortError';
            reject(error);
          });
        })
    );

    const running = runSourceTest(config, 'custom');
    const runningResult = running.catch((error: unknown) => error);
    await vi.waitFor(() => expect(runIncrementalTest).toHaveBeenCalledTimes(1));
    expect(await cancelSourceTest('custom')).toBe(true);
    await expect(runningResult).resolves.toMatchObject({ name: 'AbortError' });
    expect(await status(dir)).toMatchObject({
      source: 'custom',
      state: 'canceled',
    });
  });
});
