export { run, STAGES } from './pipeline';
export type { RunOptions, RunSummary, Stage } from './pipeline';

export { loadConfig, loadGithubProxyConfig } from './config/load';
export type {
  Config,
  Provider,
  ProviderMode,
  GroupBy,
  GithubProxyConfig,
} from './config/schema';

export { getRankedGithubProxies } from './middleware/github-proxy';
export type {
  RankedProxy,
  GithubProxyOptions,
} from './middleware/github-proxy';

export { downloadProviders } from './downloader';
export type { DownloadOptions, DownloadResult } from './downloader';
export { planDownloads } from './downloader/filename';
export type { DownloadPlanItem } from './downloader/filename';

export { dedupeProviders } from './dedupe/stage';
export type { DedupeSummary } from './dedupe/stage';
export { dedupeProxies, dedupeKey } from './dedupe';

export { groupProxies } from './grouper';

export {
  DEFAULT_SOURCE_ID,
  loadProvidersFile,
  resolveProviderSource,
} from './sources';
export type { ResolvedSource } from './sources';

export { testProxies } from './tester';
export { cancelSourceTest, runSourceTest } from './tester/coordinator';
export type { TestRunState, TestRunStatus } from './tester/coordinator';
export type {
  TestOptions,
  TestSummary,
  TestFileSummary,
  TestResult,
  Engine,
} from './tester';

export type { ClashProxy } from './types';

export {
  looksLikeClashYaml,
  parseClashYaml,
  parseClashYamlReport,
} from './parser/yaml';
export type { ClashYamlParseReport, InvalidClashProxy } from './parser/yaml';
export { parseProviderText } from './parser';

export { runIncremental, runIncrementalTest } from './incremental';
export type {
  IncrementalRunOptions,
  IncrementalTestOptions,
  IncrementalDeps,
  IncrementalSummary,
  NodeState,
  NodeStore,
  ScoreProfile,
} from './incremental';
export {
  DEFAULT_SCORE_PROFILE,
  fingerprint,
  JsonNodeStore,
  StoreLockTimeoutError,
  latencyConfidence,
  MemoryNodeStore,
  canaryVerdict,
  classify,
  ewma,
  exportAvailable,
  nextInterval,
  nextTestAt,
  pickCanaries,
  scoreNode,
  SCORE_VERSION,
  selectDue,
  successRate,
} from './incremental';

export { collectSourceStats, renderSourceStatsMarkdown } from './stats/source';
export type {
  CollectSourceStatsOptions,
  NodeDetail,
  NodeTestStatus,
  ProviderDetail,
  ProviderStat,
  ProviderStatsTotals,
  SourceStatsReport,
} from './stats/source';
