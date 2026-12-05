import { loadConfig } from './config/load';
import type { Config, GroupBy } from './config/schema';
import { dedupeProviders, type DedupeSummary } from './dedupe/stage';
import { downloadProviders, type DownloadResult } from './downloader';
import {
  DEFAULT_SOURCE_ID,
  resolveProviderSource,
  type ResolvedSource,
} from './sources';
import { type Engine, type TestSummary } from './tester';
import { runSourceTest } from './tester/coordinator';
import { logger } from './utils/logger';

export type Stage = 'download' | 'dedupe' | 'test';
export const STAGES: readonly Stage[] = ['download', 'dedupe', 'test'];

export interface RunOptions {
  /** config.yaml 路径 */
  config: string;
  /** 节点来源；默认 custom */
  source?: string;
  /** 只运行这一个阶段 */
  stage?: Stage;
  /** 从这个阶段开始运行到结束（用于从中间恢复）；与 stage 同时给出时以 stage 为准 */
  from?: Stage;
  /** 覆盖 githubProxy.yaml 里的 skipApiFailed */
  skipApiFailed?: boolean;
  /** 覆盖 config.group.by */
  groupBy?: GroupBy;
  /** 覆盖 config.test.engine */
  engine?: Engine;
  /** 覆盖 config.test.concurrency */
  concurrency?: number;
  /** 覆盖 config.test.timeout（毫秒） */
  timeout?: number;
  /** 强制重新测试 Stage 3 节点，忽略测速缓存 */
  force?: boolean;
}

export interface RunSummary {
  source: string;
  resolvedSource: ResolvedSource;
  download?: DownloadResult[];
  dedupe?: DedupeSummary;
  test?: TestSummary;
}

function assertOneOf<T extends string>(
  name: string,
  v: string | undefined,
  allowed: readonly T[]
): void {
  if (v !== undefined && !allowed.includes(v as T)) {
    throw new Error(`${name} 必须是 ${allowed.join(' | ')}，收到: ${v}`);
  }
}

function assertPositiveInt(name: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
    throw new Error(`${name} 必须是正整数，收到: ${value}`);
  }
}

export async function run(options: RunOptions): Promise<RunSummary> {
  assertOneOf('stage', options.stage, STAGES);
  assertOneOf('from', options.from, STAGES);
  assertOneOf('groupBy', options.groupBy, [
    'provider',
    'region',
    'type',
  ] as const);
  assertOneOf('engine', options.engine, ['mihomo', 'tcp'] as const);
  assertPositiveInt('concurrency', options.concurrency);
  assertPositiveInt('timeout', options.timeout);

  const config = await loadConfig(options.config);
  const sourceId = options.source ?? DEFAULT_SOURCE_ID;
  const resolved = await resolveProviderSource(config, sourceId);
  const testOverrides: Partial<Config['test']> = {};
  if (options.engine !== undefined) testOverrides.engine = options.engine;
  if (options.concurrency !== undefined) {
    testOverrides.concurrency = options.concurrency;
  }
  if (options.timeout !== undefined) testOverrides.timeout = options.timeout;
  const effective: Config = {
    ...resolved.config,
    ...(options.groupBy
      ? { group: { ...resolved.config.group, by: options.groupBy } }
      : {}),
    ...(Object.keys(testOverrides).length > 0
      ? { test: { ...resolved.config.test, ...testOverrides } }
      : {}),
  };
  logger.info(
    `[source] ${resolved.id}: ${effective.providers.length} 个 provider，` +
      `输出 ${effective.outputDir}，下载 ${effective.downloadDir}`
  );

  const stages: readonly Stage[] = options.stage
    ? [options.stage]
    : STAGES.slice(STAGES.indexOf(options.from ?? 'download'));

  const summary: RunSummary = {
    source: resolved.id,
    resolvedSource: resolved,
  };
  for (const stage of stages) {
    if (stage === 'download') {
      summary.download = await downloadProviders(effective, {
        skipApiFailed: options.skipApiFailed,
      });
    } else if (stage === 'dedupe') {
      summary.dedupe = await dedupeProviders(effective);
    } else {
      summary.test = await runSourceTest(effective, resolved.id, {
        engine: options.engine,
        concurrency: options.concurrency,
        timeout: options.timeout,
        force: options.force,
      });
    }
  }
  return summary;
}
