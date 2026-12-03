import { z } from "zod";
import { spawn, spawnSync } from "node:child_process";
declare const ConfigSchema: z.ZodEffects<z.ZodObject<{
  githubProxyConfig: z.ZodDefault<z.ZodString>;
  downloadDir: z.ZodDefault<z.ZodString>;
  outputDir: z.ZodDefault<z.ZodString>;
  /** provider 下载文件的复用时间（毫秒）；0 表示每次都重新下载 */
  downloadUpdateInterval: z.ZodDefault<z.ZodNumber>;
  /** Stage 3 节点测速结果复用时间（毫秒）；0 表示每次都重新测速 */
  updateInterval: z.ZodDefault<z.ZodNumber>;
  providers: z.ZodEffects<z.ZodArray<z.ZodObject<{
    name: z.ZodString;
    type: z.ZodEnum<["yaml", "base64"]>;
    url: z.ZodEffects<z.ZodUnion<[z.ZodString, z.ZodArray<z.ZodString, "many">]>, string[], string | string[]>;
    mode: z.ZodDefault<z.ZodEnum<["normal", "skipTest", "unused"]>>;
    /** method 1 的主配置来源；可被 sources.<id>.mainConfig 覆盖 */
    main: z.ZodOptional<z.ZodBoolean>;
  }, "strip", z.ZodTypeAny, {
    name: string;
    type: "yaml" | "base64";
    url: string[];
    mode: "normal" | "skipTest" | "unused";
    main?: boolean | undefined;
  }, {
    name: string;
    type: "yaml" | "base64";
    url: string | string[];
    mode?: "normal" | "skipTest" | "unused" | undefined;
    main?: boolean | undefined;
  }>, "many">, {
    name: string;
    type: "yaml" | "base64";
    url: string[];
    mode: "normal" | "skipTest" | "unused";
    main?: boolean | undefined;
  }[], {
    name: string;
    type: "yaml" | "base64";
    url: string | string[];
    mode?: "normal" | "skipTest" | "unused" | undefined;
    main?: boolean | undefined;
  }[]>;
  /** CFW 来源配置；custom / flClashNode / jiedian 等 */
  sources: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodEffects<z.ZodObject<{
    type: z.ZodEnum<["config", "flclash", "file"]>;
    useTested: z.ZodDefault<z.ZodBoolean>;
    testBeforeGenerate: z.ZodDefault<z.ZodBoolean>;
    method: z.ZodOptional<z.ZodUnion<[z.ZodLiteral<1>, z.ZodLiteral<2>]>>;
    templateset: z.ZodOptional<z.ZodUnion<[z.ZodString, z.ZodNumber]>>;
    mainConfig: z.ZodOptional<z.ZodString>;
    providersFile: z.ZodOptional<z.ZodString>;
  }, "strip", z.ZodTypeAny, {
    type: "config" | "flclash" | "file";
    useTested: boolean;
    testBeforeGenerate: boolean;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }, {
    type: "config" | "flclash" | "file";
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }>, {
    type: "config" | "flclash" | "file";
    useTested: boolean;
    testBeforeGenerate: boolean;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }, {
    type: "config" | "flclash" | "file";
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }>>>;
  group: z.ZodDefault<z.ZodObject<{
    by: z.ZodDefault<z.ZodEnum<["provider", "region", "type"]>>;
    regionRules: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
  }, "strip", z.ZodTypeAny, {
    by: "type" | "provider" | "region";
    regionRules?: Record<string, string> | undefined;
  }, {
    by?: "type" | "provider" | "region" | undefined;
    regionRules?: Record<string, string> | undefined;
  }>>;
  test: z.ZodDefault<z.ZodObject<{
    engine: z.ZodDefault<z.ZodEnum<["mihomo", "tcp"]>>;
    mihomoPath: z.ZodDefault<z.ZodString>;
    /** 按平台优先尝试的内核路径；都不可用时再回退 mihomoPath / PATH */
    mihomoPaths: z.ZodDefault<z.ZodObject<{
      windows: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
      linux: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
    }, "strip", z.ZodTypeAny, {
      windows: string[];
      linux: string[];
    }, {
      windows?: string[] | undefined;
      linux?: string[] | undefined;
    }>>;
    url: z.ZodDefault<z.ZodString>;
    timeout: z.ZodDefault<z.ZodNumber>;
    concurrency: z.ZodDefault<z.ZodNumber>;
    /** 是否用 _nodp.yaml 内容 fingerprint 作为测速缓存有效性依据 */
    cacheFingerprint: z.ZodDefault<z.ZodBoolean>;
  }, "strip", z.ZodTypeAny, {
    url: string;
    engine: "mihomo" | "tcp";
    mihomoPath: string;
    mihomoPaths: {
      windows: string[];
      linux: string[];
    };
    timeout: number;
    concurrency: number;
    cacheFingerprint: boolean;
  }, {
    url?: string | undefined;
    engine?: "mihomo" | "tcp" | undefined;
    mihomoPath?: string | undefined;
    mihomoPaths?: {
      windows?: string[] | undefined;
      linux?: string[] | undefined;
    } | undefined;
    timeout?: number | undefined;
    concurrency?: number | undefined;
    cacheFingerprint?: boolean | undefined;
  }>>;
}, "strip", z.ZodTypeAny, {
  test: {
    url: string;
    engine: "mihomo" | "tcp";
    mihomoPath: string;
    mihomoPaths: {
      windows: string[];
      linux: string[];
    };
    timeout: number;
    concurrency: number;
    cacheFingerprint: boolean;
  };
  githubProxyConfig: string;
  downloadDir: string;
  outputDir: string;
  downloadUpdateInterval: number;
  updateInterval: number;
  providers: {
    name: string;
    type: "yaml" | "base64";
    url: string[];
    mode: "normal" | "skipTest" | "unused";
    main?: boolean | undefined;
  }[];
  sources: Record<string, {
    type: "config" | "flclash" | "file";
    useTested: boolean;
    testBeforeGenerate: boolean;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }>;
  group: {
    by: "type" | "provider" | "region";
    regionRules?: Record<string, string> | undefined;
  };
}, {
  providers: {
    name: string;
    type: "yaml" | "base64";
    url: string | string[];
    mode?: "normal" | "skipTest" | "unused" | undefined;
    main?: boolean | undefined;
  }[];
  test?: {
    url?: string | undefined;
    engine?: "mihomo" | "tcp" | undefined;
    mihomoPath?: string | undefined;
    mihomoPaths?: {
      windows?: string[] | undefined;
      linux?: string[] | undefined;
    } | undefined;
    timeout?: number | undefined;
    concurrency?: number | undefined;
    cacheFingerprint?: boolean | undefined;
  } | undefined;
  githubProxyConfig?: string | undefined;
  downloadDir?: string | undefined;
  outputDir?: string | undefined;
  downloadUpdateInterval?: number | undefined;
  updateInterval?: number | undefined;
  sources?: Record<string, {
    type: "config" | "flclash" | "file";
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }> | undefined;
  group?: {
    by?: "type" | "provider" | "region" | undefined;
    regionRules?: Record<string, string> | undefined;
  } | undefined;
}>, {
  test: {
    url: string;
    engine: "mihomo" | "tcp";
    mihomoPath: string;
    mihomoPaths: {
      windows: string[];
      linux: string[];
    };
    timeout: number;
    concurrency: number;
    cacheFingerprint: boolean;
  };
  githubProxyConfig: string;
  downloadDir: string;
  outputDir: string;
  downloadUpdateInterval: number;
  updateInterval: number;
  providers: {
    name: string;
    type: "yaml" | "base64";
    url: string[];
    mode: "normal" | "skipTest" | "unused";
    main?: boolean | undefined;
  }[];
  sources: Record<string, {
    type: "config" | "flclash" | "file";
    useTested: boolean;
    testBeforeGenerate: boolean;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }>;
  group: {
    by: "type" | "provider" | "region";
    regionRules?: Record<string, string> | undefined;
  };
}, {
  providers: {
    name: string;
    type: "yaml" | "base64";
    url: string | string[];
    mode?: "normal" | "skipTest" | "unused" | undefined;
    main?: boolean | undefined;
  }[];
  test?: {
    url?: string | undefined;
    engine?: "mihomo" | "tcp" | undefined;
    mihomoPath?: string | undefined;
    mihomoPaths?: {
      windows?: string[] | undefined;
      linux?: string[] | undefined;
    } | undefined;
    timeout?: number | undefined;
    concurrency?: number | undefined;
    cacheFingerprint?: boolean | undefined;
  } | undefined;
  githubProxyConfig?: string | undefined;
  downloadDir?: string | undefined;
  outputDir?: string | undefined;
  downloadUpdateInterval?: number | undefined;
  updateInterval?: number | undefined;
  sources?: Record<string, {
    type: "config" | "flclash" | "file";
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
  }> | undefined;
  group?: {
    by?: "type" | "provider" | "region" | undefined;
    regionRules?: Record<string, string> | undefined;
  } | undefined;
}>;
type Config = z.infer<typeof ConfigSchema>;
type Provider = Config['providers'][number];
type ProviderMode = Provider['mode'];
type Source = Config['sources'][string];
type GroupBy = Config['group']['by'];
declare const GithubProxyConfigSchema: z.ZodObject<{
  skipApiFailed: z.ZodDefault<z.ZodBoolean>;
  /** JSON/ts 源结果缓存时间（毫秒）；0 表示不缓存 */
  updateInterval: z.ZodDefault<z.ZodNumber>;
  /** 缓存文件，相对 githubProxy.yaml 所在目录 */
  cacheFile: z.ZodDefault<z.ZodString>;
  proxies: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
  latencyTest: z.ZodDefault<z.ZodObject<{
    target: z.ZodDefault<z.ZodString>;
    /** 响应体必须包含的字符串，用来识别「200 但内容被改写」的代理；空串表示不检查 */
    expect: z.ZodDefault<z.ZodString>;
    timeout: z.ZodDefault<z.ZodNumber>;
    concurrency: z.ZodDefault<z.ZodNumber>;
  }, "strip", z.ZodTypeAny, {
    timeout: number;
    concurrency: number;
    target: string;
    expect: string;
  }, {
    timeout?: number | undefined;
    concurrency?: number | undefined;
    target?: string | undefined;
    expect?: string | undefined;
  }>>;
  providers: z.ZodArray<z.ZodDiscriminatedUnion<"type", [z.ZodObject<{
    type: z.ZodLiteral<"json">;
    /** 响应 JSON 里数组的路径，如 `mirrors`、`data.list`；空串表示根就是数组 */
    path: z.ZodDefault<z.ZodString>;
    urlField: z.ZodString;
    statusField: z.ZodOptional<z.ZodString>;
    /** statusField 的值落在这个集合里才算成功（大小写不敏感，按字符串比较） */
    okValues: z.ZodDefault<z.ZodArray<z.ZodUnion<[z.ZodString, z.ZodNumber, z.ZodBoolean]>, "many">>;
    latencyField: z.ZodDefault<z.ZodString>;
    name: z.ZodString;
    api: z.ZodString;
  }, "strip", z.ZodTypeAny, {
    name: string;
    type: "json";
    path: string;
    urlField: string;
    okValues: (string | number | boolean)[];
    latencyField: string;
    api: string;
    statusField?: string | undefined;
  }, {
    name: string;
    type: "json";
    urlField: string;
    api: string;
    path?: string | undefined;
    statusField?: string | undefined;
    okValues?: (string | number | boolean)[] | undefined;
    latencyField?: string | undefined;
  }>, z.ZodObject<{
    type: z.ZodLiteral<"ts-array">;
    export: z.ZodString;
    urlField: z.ZodDefault<z.ZodString>;
    name: z.ZodString;
    api: z.ZodString;
  }, "strip", z.ZodTypeAny, {
    name: string;
    type: "ts-array";
    urlField: string;
    api: string;
    export: string;
  }, {
    name: string;
    type: "ts-array";
    api: string;
    export: string;
    urlField?: string | undefined;
  }>]>, "many">;
}, "strip", z.ZodTypeAny, {
  updateInterval: number;
  providers: ({
    name: string;
    type: "json";
    path: string;
    urlField: string;
    okValues: (string | number | boolean)[];
    latencyField: string;
    api: string;
    statusField?: string | undefined;
  } | {
    name: string;
    type: "ts-array";
    urlField: string;
    api: string;
    export: string;
  })[];
  skipApiFailed: boolean;
  cacheFile: string;
  proxies: string[];
  latencyTest: {
    timeout: number;
    concurrency: number;
    target: string;
    expect: string;
  };
}, {
  providers: ({
    name: string;
    type: "json";
    urlField: string;
    api: string;
    path?: string | undefined;
    statusField?: string | undefined;
    okValues?: (string | number | boolean)[] | undefined;
    latencyField?: string | undefined;
  } | {
    name: string;
    type: "ts-array";
    api: string;
    export: string;
    urlField?: string | undefined;
  })[];
  updateInterval?: number | undefined;
  skipApiFailed?: boolean | undefined;
  cacheFile?: string | undefined;
  proxies?: string[] | undefined;
  latencyTest?: {
    timeout?: number | undefined;
    concurrency?: number | undefined;
    target?: string | undefined;
    expect?: string | undefined;
  } | undefined;
}>;
type GithubProxyConfig = z.infer<typeof GithubProxyConfigSchema>;
interface ClashProxy {
  name: string;
  type: string;
  server: string;
  port: number;
  [key: string]: unknown;
}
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
interface FlclashProvider {
  name: string;
  type: string;
  url: string[];
}
interface ResolveSourceDeps {
  /** 测试注入；默认调用 genFlclashNode() */
  genFlclash?: () => Promise<FlclashProvider[]>;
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
interface TestResult {
  ok: boolean;
  /** 毫秒 */
  latency?: number;
  error?: string;
  /** 该引擎无法测试此节点（如 TCP 引擎遇到 UDP 协议） */
  skipped?: boolean;
  /** provider 配置为 skipTest，未经测速直接保留 */
  bypassed?: boolean;
  bypassReason?: string;
}
type Engine = 'mihomo' | 'tcp';
interface MihomoDeps {
  /** 测试注入；默认 node:child_process.spawn */
  spawn?: typeof spawn;
  /** 测试注入；默认 node:child_process.spawnSync */
  spawnSync?: typeof spawnSync;
  /** 测试注入；默认全局 fetch */
  fetchImpl?: typeof fetch;
  /** 启动等待上限，默认 15000ms */
  startTimeoutMs?: number;
  /** /version 轮询间隔，默认 200ms */
  startPollMs?: number;
}
/** 降级方案：只判断 server:port 的 TCP 是否可连，不代表代理本身可用。 */
declare function testWithTcp(proxies: readonly ClashProxy[], opts: {
  timeout: number;
  concurrency: number;
  signal?: AbortSignal;
}): Promise<TestResult[]>;
interface TestOptions {
  /** 覆盖 config.test.engine */
  engine?: Engine;
  /** 忽略 Stage 3 测速缓存，强制重新测试 */
  force?: boolean;
  /** 测试注入：mihomo 的 spawn/spawnSync/fetch 和启动超时 */
  mihomoDeps?: MihomoDeps;
  /** 测试注入：TCP 测试函数 */
  tcpTest?: typeof testWithTcp;
  /** 来源 id，用于 tested manifest */
  sourceId?: string;
  /** 取消信号；取消时不得提交 manifest */
  signal?: AbortSignal;
  /** 当前来源执行代号，用于排查旧任务 */
  epoch?: number;
}
interface TestFileSummary {
  key: string;
  total: number;
  ok: number;
  path: string;
  reportPath: string;
  /** 该文件结果实际使用的引擎（缓存文件可能与本次新测文件不同） */
  engine: Engine;
  /** 未经测速直接保留的节点数 */
  bypassed: number;
  cached: boolean;
  cacheAgeMs?: number;
}
interface TestSummary {
  engine: Engine;
  files: TestFileSummary[];
}
/**
 * Stage 3：读 output/nodp/*_nodp.yaml → 按文件判断缓存 → 只测未命中文件 →
 * 写 output/tested/{key}_tested.yaml 和 {key}_tested.report.json。
 * 所有未命中文件的节点一起测，只启动一次内核。
 * 同一进程内，相同有效配置和输入文件的并发调用共享同一个执行结果。
 */
export declare function testProxies(config: Config, options?: TestOptions): Promise<TestSummary>;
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
export type { ClashProxy, Config, DedupeSummary, DownloadOptions, DownloadResult, Engine, GithubProxyConfig, GithubProxyOptions, GroupBy, Provider, ProviderMode, RankedProxy, ResolvedSource, RunOptions, RunSummary, Stage, TestFileSummary, TestOptions, TestResult, TestRunState, TestRunStatus, TestSummary };