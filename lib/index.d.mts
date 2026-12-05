import { $ as Source, B as TestFileSummary, C as IncrementalTestOptions, E as IncrementalRunOptions, G as TestResult, H as TestSummary, J as Config, K as ClashProxy, L as NodeState, N as IncrementalSummary, O as runIncremental, Q as ProviderMode, R as NodeStore, T as IncrementalDeps, U as testProxies, V as TestOptions, W as Engine, X as GroupBy, Y as GithubProxyConfig, Z as Provider, _ as nextTestAt, a as exportAvailable, c as DEFAULT_SCORE_PROFILE, d as ewma, f as latencyConfidence, g as nextInterval, h as classify, l as SCORE_VERSION, m as selectDue, n as MemoryNodeStore, o as canaryVerdict, p as scoreNode, q as ProviderType, r as JsonNodeStore, s as pickCanaries, t as StoreLockTimeoutError, u as ScoreProfile, v as successRate, w as runIncrementalTest, x as fingerprint } from "./index2.mjs";
/** type | server(小写) | port | (password 或 uuid) | ws-path(有则加入) */
export declare function dedupeKey(p: ClashProxy): string;
interface TaggedProxy {
  proxy: ClashProxy;
  /** 首次出现该节点的 provider */
  provider: string;
}
interface DedupeStats {
  total: number;
  unique: number;
  duplicates: number;
  /** 因重名被加了后缀的节点数 */
  renamed: number;
}
/**
 * 全局去重（保留首次出现者）+ 全局 name 唯一。
 * 输入顺序即优先级：先出现的 provider、再按其内部顺序。
 * 不修改入参对象。
 */
export declare function dedupeProxies(inputs: readonly {
  provider: string;
  proxies: readonly ClashProxy[];
}[]): {
  items: TaggedProxy[];
  stats: DedupeStats;
};
interface DedupeSummary extends DedupeStats {
  groupBy: Config['group']['by'];
  unusedProviders: number;
  skipTestNodes: number;
  /** 写出的文件：组名 → { 路径, 节点数 } */
  files: {
    key: string;
    path: string;
    count: number;
  }[];
}
/**
 * Stage 2：读 download 目录里的文件 → 解析 → 全局去重 → 分组 → output/nodp/{key}_nodp.yaml
 * 文件位置由 planDownloads 重新计算得到（和 Stage 1 一致），不靠文件名前缀匹配。
 */
export declare function dedupeProviders(config: Config): Promise<DedupeSummary>;
interface RankedProxy {
  url: string;
  /** 本机实测延迟（毫秒） */
  latency: number;
  /** 首个来源 */
  source: string;
  sources: string[];
}
interface CacheOptions {
  /** 获取锁的最长等待时间，超时抛错；默认 5000ms */
  lockTimeoutMs?: number;
  /** 锁文件 mtime 超过该值视为崩溃残留，可删除；默认 10000ms */
  staleLockMs?: number;
  /** 重试间隔；默认 50ms */
  lockRetryMs?: number;
}
interface GithubProxyOptions {
  /** 优先级最高；不传则用 githubProxy.yaml 里的值，再默认 true */
  skipApiFailed?: boolean;
  /** 测试时注入 */
  fetchImpl?: typeof fetch;
  /** 测试/长进程注入当前时间；默认 Date.now */
  now?: () => number;
  /** 缓存锁的调优参数，测试时可缩短等待；一般无需设置 */
  cacheOptions?: CacheOptions;
}
/**
 * 取得按本机延迟升序排列的 GitHub 代理前缀列表。
 * 1. 并发请求 json 源；2. 取 ts-array 源（直连失败则用前面得到的代理重试）；
 * 3. 规范化合并去重；4. 按 skipApiFailed 预过滤；5. 本机实测排序。
 */
export declare function getRankedGithubProxies(configPath: string, options?: GithubProxyOptions): Promise<RankedProxy[]>;
interface DownloadOptions {
  /** 直接提供已排序的代理，跳过中间件（测试或复用时用） */
  proxies?: RankedProxy[];
  skipApiFailed?: boolean;
  /** 每个 GitHub 文件最多尝试多少个代理，默认 8 */
  maxProxyAttempts?: number;
  /** 并发下载数，默认 4 */
  concurrency?: number;
  /** 覆盖 config.downloadUpdateInterval；0 表示不使用文件缓存 */
  updateInterval?: number;
  timeout?: number;
  fetchImpl?: typeof fetch;
}
interface DownloadResult {
  provider: string;
  url: string;
  fileName: string;
  path: string;
  ok: boolean;
  /** 实际成功的途径：代理前缀 / 'direct' / 'original' / 'cache' */
  via?: string;
  error?: string;
}
export declare function downloadProviders(config: Config, options?: DownloadOptions): Promise<DownloadResult[]>;
export declare const DEFAULT_SOURCE_ID = "custom";
interface ResolveSourceDeps {
  /** 测试注入；参数是已解析的本地模块绝对路径 */
  importModule?: (file: string) => Promise<Record<string, unknown>>;
}
interface ResolvedSource {
  id: string;
  setting: Source;
  providers: Provider[];
  /** method 1 可用的共享主配置 provider（config.providers[].main） */
  mainProviders: Provider[];
  /** providers/outputDir 已按来源覆盖 */
  config: Config;
}
export declare function loadProvidersFile(file: string): Promise<Provider[]>;
export declare function resolveProviderSource(config: Config, id?: string, deps?: ResolveSourceDeps): Promise<ResolvedSource>;
type Stage = 'download' | 'dedupe' | 'test';
export declare const STAGES: readonly Stage[];
interface RunOptions {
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
interface RunSummary {
  source: string;
  resolvedSource: ResolvedSource;
  download?: DownloadResult[];
  dedupe?: DedupeSummary;
  test?: TestSummary;
}
export declare function run(options: RunOptions): Promise<RunSummary>;
/**
 * 读取 config.yaml。其中的相对路径按「配置文件所在目录」解析，返回的路径均为绝对路径。
 */
export declare function loadConfig(configPath: string): Promise<Config>;
export declare function loadGithubProxyConfig(file: string): Promise<GithubProxyConfig>;
interface DownloadPlanItem {
  provider: string;
  type: Provider['type'];
  /** config 里写的原始 URL */
  url: string;
  fileName: string;
}
/**
 * 为所有 provider 的所有 url 生成确定的文件名：`{name}_{远程文件名}`。
 * 纯函数、不依赖网络，下载阶段和去重阶段都用它，因此不需要靠文件名前缀去匹配文件。
 * - 全局范围内重名（忽略大小写）追加序号：`fanpx_clash-meta.1.yaml`
 * - 没有远程文件名：`{name}_{该 provider 内 url 序号，从 1 起}.txt`
 */
export declare function planDownloads(providers: readonly Provider[]): DownloadPlanItem[];
/** 分组；Map 的 key 顺序为首次出现顺序，组内顺序保持输入顺序。 */
export declare function groupProxies(items: readonly TaggedProxy[], by: GroupBy, regionRules?: Record<string, string>): Map<string, ClashProxy[]>;
type TestRunState = 'running' | 'succeeded' | 'failed' | 'canceled';
interface TestRunStatus {
  source: string;
  epoch: number;
  state: TestRunState;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  files?: number;
  error?: string;
}
/**
 * 同一来源的测速调度：
 * - 相同指纹合并到同一个 Promise；
 * - 不同指纹取消旧任务，运行最新任务；
 * - 不同来源各自独立。
 */
export declare function runSourceTest(config: Config, sourceId: string, options?: Omit<TestOptions, 'signal' | 'epoch' | 'sourceId'>): Promise<TestSummary>;
export declare function cancelSourceTest(sourceId: string): Promise<boolean>;
/** 看起来像 Clash YAML（顶层有 proxies:） */
export declare function looksLikeClashYaml(text: string): boolean;
interface InvalidClashProxy {
  name: string;
  type: string;
  errors: string[];
}
interface ClashYamlParseReport {
  /** 通过 isProxyLike 的原始节点数 */
  total: number;
  /** 清洗、校验后保留的节点 */
  proxies: ClashProxy[];
  /** 被丢弃的节点及原因 */
  invalid: InvalidClashProxy[];
}
/** 与 parseClashYaml 相同，但额外返回被丢弃节点的明细，供调试脚本使用。 */
export declare function parseClashYamlReport(text: string): ClashYamlParseReport;
/**
 * 解析 Clash YAML，取 `proxies`（兼容旧版 `Proxy`、proxy-provider 的 `payload`、根为数组）。
 * 用 json:true 让重复 key 后者覆盖，而不是整个文件解析失败——订阅文件里常见。
 */
export declare function parseClashYaml(text: string): ClashProxy[];
interface ShareLinkParseResult {
  proxies: ClashProxy[];
  /** converter 报告无法识别的行数 */
  skipped: number;
}
/** 按 provider.type 分发；类型和实际内容不符时互相兜底。 */
export declare function parseProviderText(type: ProviderType, text: string): ShareLinkParseResult;
type NodeTestStatus = 'ok' | 'failed' | 'skipped' | 'bypassed' | 'untested';
interface ProviderStat {
  name: string;
  mode: ProviderMode;
  /** 下载文件解析出的原始节点数；下载不完整时为已解析到的数量。 */
  raw: number;
  /** 同一 provider 内按去重 key 去重后的数量；下载不完整时为 null。 */
  sourceUnique: number | null;
  /** 全局去重后实际归到该 provider 的节点数（nodp 产物）。 */
  deduped: number;
  /** 该去重 key 只出现在这个 provider 的节点数；无法精确判断时为 null。 */
  onlyInProvider: number | null;
  /** 有 tested report 记录、且不是 skipTest bypass 的节点数。 */
  tested: number;
  passed: number;
  failed: number;
  skipped: number;
  bypassed: number;
  untested: number;
  /** 通过 / 已测。没有已测节点时为 null。 */
  passRate: number | null;
  /** 已测 / 去重后。没有去重后节点时为 null。 */
  coverage: number | null;
}
interface ProviderStatsTotals {
  raw: number;
  sourceUnique: number | null;
  deduped: number;
  onlyInProvider: number | null;
  tested: number;
  passed: number;
  failed: number;
  skipped: number;
  bypassed: number;
  untested: number;
  passRate: number | null;
  coverage: number | null;
}
interface NodeDetail {
  name: string;
  type: string;
  server: string;
  port: number;
  status: NodeTestStatus;
  /** 本轮 report 的延迟；没有时回退到 state.delayEwma。 */
  latencyMs: number | null;
  /** state.okCnt / state.testCnt，范围 0~1。 */
  stability: number | null;
  testCount: number;
  okCount: number;
  failStreak: number;
  lastError?: string;
}
interface ProviderDetail {
  provider: string;
  total: number;
  shown: number;
  truncated: boolean;
  nodes: NodeDetail[];
}
interface SourceStatsReport {
  version: 1;
  generatedAt: string;
  source: string;
  configFile: string | null;
  paths: {
    downloadDir: string;
    nodpDir: string;
    testedDir: string;
  };
  rawComplete: boolean;
  totals: ProviderStatsTotals;
  providers: ProviderStat[];
  detail?: ProviderDetail;
  warnings: string[];
}
interface CollectSourceStatsOptions {
  config: Config;
  source?: string;
  /** 指定后输出该 provider 的节点明细。 */
  provider?: string;
  /** 明细最多输出多少个；0 表示全部，默认 100。 */
  detailLimit?: number;
  configFile?: string;
  now?: Date;
}
export declare function collectSourceStats(options: CollectSourceStatsOptions): Promise<SourceStatsReport>;
export declare function renderSourceStatsMarkdown(report: SourceStatsReport): string;
export { type ClashProxy, type ClashYamlParseReport, type CollectSourceStatsOptions, type Config, DEFAULT_SCORE_PROFILE, type DedupeSummary, type DownloadOptions, type DownloadPlanItem, type DownloadResult, type Engine, type GithubProxyConfig, type GithubProxyOptions, type GroupBy, type IncrementalDeps, type IncrementalRunOptions, type IncrementalSummary, type IncrementalTestOptions, type InvalidClashProxy, JsonNodeStore, MemoryNodeStore, type NodeDetail, type NodeState, type NodeStore, type NodeTestStatus, type Provider, type ProviderDetail, type ProviderMode, type ProviderStat, type ProviderStatsTotals, type RankedProxy, type ResolvedSource, type RunOptions, type RunSummary, SCORE_VERSION, type ScoreProfile, type SourceStatsReport, type Stage, StoreLockTimeoutError, type TestFileSummary, type TestOptions, type TestResult, type TestRunState, type TestRunStatus, type TestSummary, canaryVerdict, classify, ewma, exportAvailable, fingerprint, latencyConfidence, nextInterval, nextTestAt, pickCanaries, runIncremental, runIncrementalTest, scoreNode, selectDue, successRate, testProxies };