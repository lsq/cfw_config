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

export { dedupeProviders } from './dedupe/stage';
export type { DedupeSummary } from './dedupe/stage';
export { dedupeProxies, dedupeKey } from './dedupe';

export { groupProxies } from './grouper';

export { testProxies } from './tester';
export type {
  TestOptions,
  TestSummary,
  TestFileSummary,
  TestResult,
  Engine,
} from './tester';

export type { ClashProxy } from './types';
