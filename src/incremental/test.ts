import type { Config } from '../config/schema';
import type { TestSummary } from '../tester';
import type { Engine } from '../tester/types';
import { runIncremental, type IncrementalDeps } from './runner';

export interface IncrementalTestOptions {
  /** 已按 source 覆盖的配置，outputDir 指向 outputs/{source} */
  config: Config;
  source: string;
  engine?: Engine;
  concurrency?: number;
  timeout?: number;
  force?: boolean;
  epoch?: number;
  signal?: AbortSignal;
  lock?: boolean;
  now?: number;
  deps?: IncrementalDeps;
}

function applyOverrides(
  config: Config,
  options: IncrementalTestOptions
): Config {
  const test: Config['test'] = {
    ...config.test,
    ...(options.engine !== undefined ? { engine: options.engine } : {}),
  };
  const l2: Config['incremental']['l2'] = {
    ...config.incremental.l2,
    ...(options.concurrency !== undefined
      ? { concurrency: options.concurrency }
      : {}),
    ...(options.timeout !== undefined ? { timeoutMs: options.timeout } : {}),
  };
  return {
    ...config,
    test,
    incremental: { ...config.incremental, l2 },
  };
}

/**
 * Stage 3 的新入口：用增量 L0-L2 结果生成 tested 快照。
 * 保留旧 `testProxies` 的返回结构，供 pipeline / CFW 调用方复用。
 */
export async function runIncrementalTest(
  options: IncrementalTestOptions
): Promise<TestSummary> {
  const summary = await runIncremental({
    configObject: applyOverrides(options.config, options),
    source: options.source,
    force: options.force,
    epoch: options.epoch,
    writeTested: true,
    lock: options.lock,
    now: options.now,
    signal: options.signal,
    deps: options.deps,
  });
  return summary.tested ?? { engine: summary.l2.engine, files: [] };
}
