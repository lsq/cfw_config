import path from 'node:path';
import type { Config } from '../config/schema';
import { runIncrementalTest } from '../incremental/test';
import { logger } from '../utils/logger';
import { providersHash, testConfigHash, writeFileAtomic } from './manifest';
import type { TestOptions, TestSummary } from './index';

interface ActiveRun {
  key: string;
  epoch: number;
  statusFile: string;
  controller: AbortController;
  promise: Promise<TestSummary>;
}

const active = new Map<string, ActiveRun>();
let nextEpoch = 1;

export type TestRunState = 'running' | 'succeeded' | 'failed' | 'canceled';

export interface TestRunStatus {
  source: string;
  epoch: number;
  state: TestRunState;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  files?: number;
  error?: string;
}

function statusFile(config: Config): string {
  return path.join(config.outputDir, '.test-status.json');
}

async function writeStatus(file: string, status: TestRunStatus): Promise<void> {
  try {
    await writeFileAtomic(file, `${JSON.stringify(status, null, 2)}\n`);
  } catch (e) {
    logger.warn(
      `[test] 写入状态文件失败 ${file}: ${
        e instanceof Error ? e.message : String(e)
      }`
    );
  }
}

function isAbort(e: unknown): boolean {
  return (
    (e instanceof Error && e.name === 'AbortError') ||
    (e instanceof Error && /取消/.test(e.message))
  );
}

function runKey(config: Config, options: TestOptions): string {
  return JSON.stringify({
    outputDir: config.outputDir,
    providersHash: providersHash(config.providers),
    testHash: testConfigHash(config),
    incremental: config.incremental,
    engine: options.engine ?? config.test.engine,
    concurrency: options.concurrency,
    timeout: options.timeout,
    force: Boolean(options.force),
  });
}

/**
 * 同一来源的测速调度：
 * - 相同指纹合并到同一个 Promise；
 * - 不同指纹取消旧任务，运行最新任务；
 * - 不同来源各自独立。
 */
export async function runSourceTest(
  config: Config,
  sourceId: string,
  options: Omit<TestOptions, 'signal' | 'epoch' | 'sourceId'> = {}
): Promise<TestSummary> {
  const key = runKey(config, options);
  const existing = active.get(sourceId);
  if (existing?.key === key) {
    logger.info(`[test] source=${sourceId} 合并到正在进行的测速`);
    return existing.promise;
  }

  if (existing) {
    logger.info(
      `[test] source=${sourceId} 配置已变化，取消旧任务 epoch=${existing.epoch}`
    );
    const now = new Date().toISOString();
    await writeStatus(existing.statusFile, {
      source: sourceId,
      epoch: existing.epoch,
      state: 'canceled',
      startedAt: now,
      updatedAt: now,
      finishedAt: now,
      error: '被新的测速请求取消',
    });
    existing.controller.abort();
    existing.promise.catch(() => undefined);
  }

  const epoch = nextEpoch++;
  const controller = new AbortController();
  const file = statusFile(config);
  const startedAt = new Date().toISOString();
  logger.info(`[test] source=${sourceId} 启动 epoch=${epoch}`);
  let releaseStart!: () => void;
  const startGate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  const promise = startGate
    .then(() =>
      runIncrementalTest({
        config,
        source: sourceId,
        engine: options.engine,
        concurrency: options.concurrency,
        timeout: options.timeout,
        force: options.force,
        signal: controller.signal,
        epoch,
      })
    )
    .then(async (summary) => {
      const current = active.get(sourceId);
      if (current?.epoch === epoch) {
        const now = new Date().toISOString();
        await writeStatus(file, {
          source: sourceId,
          epoch,
          state: 'succeeded',
          startedAt,
          updatedAt: now,
          finishedAt: now,
          files: summary.files.length,
        });
      }
      return summary;
    })
    .catch(async (e: unknown) => {
      const current = active.get(sourceId);
      if (current?.epoch === epoch) {
        const now = new Date().toISOString();
        await writeStatus(file, {
          source: sourceId,
          epoch,
          state:
            controller.signal.aborted || isAbort(e) ? 'canceled' : 'failed',
          startedAt,
          updatedAt: now,
          finishedAt: now,
          error: e instanceof Error ? e.message : String(e),
        });
      }
      throw e;
    })
    .finally(() => {
      const current = active.get(sourceId);
      if (current?.epoch === epoch) active.delete(sourceId);
    });
  active.set(sourceId, { key, epoch, statusFile: file, controller, promise });
  await writeStatus(file, {
    source: sourceId,
    epoch,
    state: 'running',
    startedAt,
    updatedAt: startedAt,
  });
  releaseStart();
  return promise;
}

export async function cancelSourceTest(sourceId: string): Promise<boolean> {
  const current = active.get(sourceId);
  if (!current) return false;
  current.controller.abort();
  active.delete(sourceId);
  const now = new Date().toISOString();
  await writeStatus(current.statusFile, {
    source: sourceId,
    epoch: current.epoch,
    state: 'canceled',
    startedAt: now,
    updatedAt: now,
    finishedAt: now,
    error: '主动取消',
  });
  return true;
}

export function clearSourceTests(): void {
  for (const run of active.values()) run.controller.abort();
  active.clear();
  nextEpoch = 1;
}

export function sourceTestSize(): number {
  return active.size;
}
