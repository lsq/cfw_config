import { loadConfig } from './config/load';
import type { Config, GroupBy } from './config/schema';
import { dedupeProviders, type DedupeSummary } from './dedupe/stage';
import { downloadProviders, type DownloadResult } from './downloader';
import { testProxies, type Engine, type TestSummary } from './tester';

export type Stage = 'download' | 'dedupe' | 'test';
export const STAGES: readonly Stage[] = ['download', 'dedupe', 'test'];

export interface RunOptions {
  /** config.yaml 路径 */
  config: string;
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
  /** 强制重新测试 Stage 3 节点，忽略测速缓存 */
  force?: boolean;
}

export interface RunSummary {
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

export async function run(options: RunOptions): Promise<RunSummary> {
  assertOneOf('stage', options.stage, STAGES);
  assertOneOf('from', options.from, STAGES);
  assertOneOf('groupBy', options.groupBy, [
    'provider',
    'region',
    'type',
  ] as const);
  assertOneOf('engine', options.engine, ['mihomo', 'tcp'] as const);

  const config = await loadConfig(options.config);
  const effective: Config = options.groupBy
    ? { ...config, group: { ...config.group, by: options.groupBy } }
    : config;

  const stages: readonly Stage[] = options.stage
    ? [options.stage]
    : STAGES.slice(STAGES.indexOf(options.from ?? 'download'));

  const summary: RunSummary = {};
  for (const stage of stages) {
    if (stage === 'download') {
      summary.download = await downloadProviders(effective, {
        skipApiFailed: options.skipApiFailed,
      });
    } else if (stage === 'dedupe') {
      summary.dedupe = await dedupeProviders(effective);
    } else {
      summary.test = await testProxies(effective, {
        engine: options.engine,
        force: options.force,
      });
    }
  }
  return summary;
}
