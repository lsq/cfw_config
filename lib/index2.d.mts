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
    type: z.ZodEnum<["config", "file", "module"]>;
    useTested: z.ZodDefault<z.ZodBoolean>;
    testBeforeGenerate: z.ZodDefault<z.ZodBoolean>;
    method: z.ZodOptional<z.ZodUnion<[z.ZodLiteral<1>, z.ZodLiteral<2>]>>;
    templateset: z.ZodOptional<z.ZodUnion<[z.ZodString, z.ZodNumber]>>;
    mainConfig: z.ZodOptional<z.ZodString>;
    providersFile: z.ZodOptional<z.ZodString>;
    /** type: module 时的本地模块路径，相对 config.yaml 所在目录解析 */
    module: z.ZodOptional<z.ZodString>;
    /** type: module 时要调用的导出函数名 */
    export: z.ZodOptional<z.ZodString>;
  }, "strip", z.ZodTypeAny, {
    type: "config" | "file" | "module";
    useTested: boolean;
    testBeforeGenerate: boolean;
    module?: string | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }, {
    type: "config" | "file" | "module";
    module?: string | undefined;
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }>, {
    type: "config" | "file" | "module";
    useTested: boolean;
    testBeforeGenerate: boolean;
    module?: string | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }, {
    type: "config" | "file" | "module";
    module?: string | undefined;
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }>>>;
  /** 增量测速库配置（L0-L2） */
  incremental: z.ZodDefault<z.ZodObject<{
    /** 输入目录；省略时按 source 推导为 outputs/{source}/nodp */
    inputDir: z.ZodOptional<z.ZodString>;
    /** 缓存目录；省略时按 source 推导为 outputs/{source}/incremental */
    storeDir: z.ZodOptional<z.ZodString>;
    /** 导出目录；省略时为 <storeDir>/available */
    outputDir: z.ZodOptional<z.ZodString>;
    scheduler: z.ZodDefault<z.ZodObject<{
      sampleRatio: z.ZodDefault<z.ZodNumber>;
      fullRunEveryHours: z.ZodDefault<z.ZodNumber>;
      goneAfterDays: z.ZodDefault<z.ZodNumber>;
      resultTtlHours: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
      sampleRatio: number;
      fullRunEveryHours: number;
      goneAfterDays: number;
      resultTtlHours: number;
    }, {
      sampleRatio?: number | undefined;
      fullRunEveryHours?: number | undefined;
      goneAfterDays?: number | undefined;
      resultTtlHours?: number | undefined;
    }>>;
    l0: z.ZodDefault<z.ZodObject<{
      enabled: z.ZodDefault<z.ZodBoolean>;
      concurrency: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
      enabled: boolean;
      concurrency: number;
    }, {
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
    }>>;
    l1: z.ZodDefault<z.ZodObject<{
      /** off：全部直接进 L2；advisory：L1 只提供顺序提示；strict：L1 失败直接淘汰。 */
      mode: z.ZodDefault<z.ZodEnum<["off", "advisory", "strict"]>>;
      concurrency: z.ZodDefault<z.ZodNumber>;
      timeoutMs: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
      mode: "off" | "advisory" | "strict";
      concurrency: number;
      timeoutMs: number;
    }, {
      mode?: "off" | "advisory" | "strict" | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
    }>>;
    l2: z.ZodDefault<z.ZodObject<{
      enabled: z.ZodDefault<z.ZodBoolean>;
      url: z.ZodDefault<z.ZodString>;
      timeoutMs: z.ZodDefault<z.ZodNumber>;
      concurrency: z.ZodDefault<z.ZodNumber>;
      instances: z.ZodDefault<z.ZodNumber>;
      batchSize: z.ZodDefault<z.ZodNumber>;
      /** 优先使用 /group/{name}/delay；失败时自动回退逐节点延迟测试。 */
      groupDelay: z.ZodDefault<z.ZodBoolean>;
      groupDelayTimeoutMs: z.ZodDefault<z.ZodNumber>;
      /** group delay 未返回结果的节点，用逐节点 /proxies/{name}/delay 确认。 */
      groupDelayFallback: z.ZodDefault<z.ZodBoolean>;
      unifiedDelay: z.ZodDefault<z.ZodBoolean>;
      logLevel: z.ZodDefault<z.ZodEnum<["silent", "error", "warning", "info", "debug"]>>;
      dns: z.ZodOptional<z.ZodDefault<z.ZodObject<{
        enable: z.ZodDefault<z.ZodBoolean>;
        ipv6: z.ZodOptional<z.ZodBoolean>;
        'use-hosts': z.ZodOptional<z.ZodBoolean>;
        'default-nameserver': z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
        nameserver: z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
        'proxy-server-nameserver': z.ZodDefault<z.ZodArray<z.ZodString, "many">>;
        'direct-nameserver': z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
      }, "strip", z.ZodTypeAny, {
        enable: boolean;
        'default-nameserver': string[];
        nameserver: string[];
        'proxy-server-nameserver': string[];
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'direct-nameserver'?: string[] | undefined;
      }, {
        enable?: boolean | undefined;
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'default-nameserver'?: string[] | undefined;
        nameserver?: string[] | undefined;
        'proxy-server-nameserver'?: string[] | undefined;
        'direct-nameserver'?: string[] | undefined;
      }>>>;
    }, "strip", z.ZodTypeAny, {
      url: string;
      enabled: boolean;
      concurrency: number;
      timeoutMs: number;
      instances: number;
      batchSize: number;
      groupDelay: boolean;
      groupDelayTimeoutMs: number;
      groupDelayFallback: boolean;
      unifiedDelay: boolean;
      logLevel: "debug" | "info" | "error" | "silent" | "warning";
      dns?: {
        enable: boolean;
        'default-nameserver': string[];
        nameserver: string[];
        'proxy-server-nameserver': string[];
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    }, {
      url?: string | undefined;
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
      instances?: number | undefined;
      batchSize?: number | undefined;
      groupDelay?: boolean | undefined;
      groupDelayTimeoutMs?: number | undefined;
      groupDelayFallback?: boolean | undefined;
      unifiedDelay?: boolean | undefined;
      logLevel?: "debug" | "info" | "error" | "silent" | "warning" | undefined;
      dns?: {
        enable?: boolean | undefined;
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'default-nameserver'?: string[] | undefined;
        nameserver?: string[] | undefined;
        'proxy-server-nameserver'?: string[] | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    }>>;
    guard: z.ZodDefault<z.ZodObject<{
      canaryCount: z.ZodDefault<z.ZodNumber>;
      canaryFailThreshold: z.ZodDefault<z.ZodNumber>;
      driftFailureThreshold: z.ZodDefault<z.ZodNumber>;
      /** 0 表示关闭 HOT 节点二次确认 */
      retryTimeoutMs: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
      canaryCount: number;
      canaryFailThreshold: number;
      driftFailureThreshold: number;
      retryTimeoutMs: number;
    }, {
      canaryCount?: number | undefined;
      canaryFailThreshold?: number | undefined;
      driftFailureThreshold?: number | undefined;
      retryTimeoutMs?: number | undefined;
    }>>;
    scoring: z.ZodDefault<z.ZodObject<{
      /** L2 默认 latency；balanced 保留原公式；speed 预留给 L3。 */
      profile: z.ZodDefault<z.ZodEnum<["latency", "balanced", "speed"]>>;
    }, "strip", z.ZodTypeAny, {
      profile: "latency" | "balanced" | "speed";
    }, {
      profile?: "latency" | "balanced" | "speed" | undefined;
    }>>;
  }, "strip", z.ZodTypeAny, {
    scheduler: {
      sampleRatio: number;
      fullRunEveryHours: number;
      goneAfterDays: number;
      resultTtlHours: number;
    };
    l0: {
      enabled: boolean;
      concurrency: number;
    };
    l1: {
      mode: "off" | "advisory" | "strict";
      concurrency: number;
      timeoutMs: number;
    };
    l2: {
      url: string;
      enabled: boolean;
      concurrency: number;
      timeoutMs: number;
      instances: number;
      batchSize: number;
      groupDelay: boolean;
      groupDelayTimeoutMs: number;
      groupDelayFallback: boolean;
      unifiedDelay: boolean;
      logLevel: "debug" | "info" | "error" | "silent" | "warning";
      dns?: {
        enable: boolean;
        'default-nameserver': string[];
        nameserver: string[];
        'proxy-server-nameserver': string[];
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    };
    guard: {
      canaryCount: number;
      canaryFailThreshold: number;
      driftFailureThreshold: number;
      retryTimeoutMs: number;
    };
    scoring: {
      profile: "latency" | "balanced" | "speed";
    };
    inputDir?: string | undefined;
    storeDir?: string | undefined;
    outputDir?: string | undefined;
  }, {
    inputDir?: string | undefined;
    storeDir?: string | undefined;
    outputDir?: string | undefined;
    scheduler?: {
      sampleRatio?: number | undefined;
      fullRunEveryHours?: number | undefined;
      goneAfterDays?: number | undefined;
      resultTtlHours?: number | undefined;
    } | undefined;
    l0?: {
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
    } | undefined;
    l1?: {
      mode?: "off" | "advisory" | "strict" | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
    } | undefined;
    l2?: {
      url?: string | undefined;
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
      instances?: number | undefined;
      batchSize?: number | undefined;
      groupDelay?: boolean | undefined;
      groupDelayTimeoutMs?: number | undefined;
      groupDelayFallback?: boolean | undefined;
      unifiedDelay?: boolean | undefined;
      logLevel?: "debug" | "info" | "error" | "silent" | "warning" | undefined;
      dns?: {
        enable?: boolean | undefined;
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'default-nameserver'?: string[] | undefined;
        nameserver?: string[] | undefined;
        'proxy-server-nameserver'?: string[] | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    } | undefined;
    guard?: {
      canaryCount?: number | undefined;
      canaryFailThreshold?: number | undefined;
      driftFailureThreshold?: number | undefined;
      retryTimeoutMs?: number | undefined;
    } | undefined;
    scoring?: {
      profile?: "latency" | "balanced" | "speed" | undefined;
    } | undefined;
  }>>;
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
    concurrency: number;
    engine: "mihomo" | "tcp";
    mihomoPath: string;
    mihomoPaths: {
      windows: string[];
      linux: string[];
    };
    timeout: number;
    cacheFingerprint: boolean;
  }, {
    url?: string | undefined;
    concurrency?: number | undefined;
    engine?: "mihomo" | "tcp" | undefined;
    mihomoPath?: string | undefined;
    mihomoPaths?: {
      windows?: string[] | undefined;
      linux?: string[] | undefined;
    } | undefined;
    timeout?: number | undefined;
    cacheFingerprint?: boolean | undefined;
  }>>;
}, "strip", z.ZodTypeAny, {
  test: {
    url: string;
    concurrency: number;
    engine: "mihomo" | "tcp";
    mihomoPath: string;
    mihomoPaths: {
      windows: string[];
      linux: string[];
    };
    timeout: number;
    cacheFingerprint: boolean;
  };
  outputDir: string;
  githubProxyConfig: string;
  downloadDir: string;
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
    type: "config" | "file" | "module";
    useTested: boolean;
    testBeforeGenerate: boolean;
    module?: string | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }>;
  incremental: {
    scheduler: {
      sampleRatio: number;
      fullRunEveryHours: number;
      goneAfterDays: number;
      resultTtlHours: number;
    };
    l0: {
      enabled: boolean;
      concurrency: number;
    };
    l1: {
      mode: "off" | "advisory" | "strict";
      concurrency: number;
      timeoutMs: number;
    };
    l2: {
      url: string;
      enabled: boolean;
      concurrency: number;
      timeoutMs: number;
      instances: number;
      batchSize: number;
      groupDelay: boolean;
      groupDelayTimeoutMs: number;
      groupDelayFallback: boolean;
      unifiedDelay: boolean;
      logLevel: "debug" | "info" | "error" | "silent" | "warning";
      dns?: {
        enable: boolean;
        'default-nameserver': string[];
        nameserver: string[];
        'proxy-server-nameserver': string[];
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    };
    guard: {
      canaryCount: number;
      canaryFailThreshold: number;
      driftFailureThreshold: number;
      retryTimeoutMs: number;
    };
    scoring: {
      profile: "latency" | "balanced" | "speed";
    };
    inputDir?: string | undefined;
    storeDir?: string | undefined;
    outputDir?: string | undefined;
  };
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
    concurrency?: number | undefined;
    engine?: "mihomo" | "tcp" | undefined;
    mihomoPath?: string | undefined;
    mihomoPaths?: {
      windows?: string[] | undefined;
      linux?: string[] | undefined;
    } | undefined;
    timeout?: number | undefined;
    cacheFingerprint?: boolean | undefined;
  } | undefined;
  outputDir?: string | undefined;
  githubProxyConfig?: string | undefined;
  downloadDir?: string | undefined;
  downloadUpdateInterval?: number | undefined;
  updateInterval?: number | undefined;
  sources?: Record<string, {
    type: "config" | "file" | "module";
    module?: string | undefined;
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }> | undefined;
  incremental?: {
    inputDir?: string | undefined;
    storeDir?: string | undefined;
    outputDir?: string | undefined;
    scheduler?: {
      sampleRatio?: number | undefined;
      fullRunEveryHours?: number | undefined;
      goneAfterDays?: number | undefined;
      resultTtlHours?: number | undefined;
    } | undefined;
    l0?: {
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
    } | undefined;
    l1?: {
      mode?: "off" | "advisory" | "strict" | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
    } | undefined;
    l2?: {
      url?: string | undefined;
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
      instances?: number | undefined;
      batchSize?: number | undefined;
      groupDelay?: boolean | undefined;
      groupDelayTimeoutMs?: number | undefined;
      groupDelayFallback?: boolean | undefined;
      unifiedDelay?: boolean | undefined;
      logLevel?: "debug" | "info" | "error" | "silent" | "warning" | undefined;
      dns?: {
        enable?: boolean | undefined;
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'default-nameserver'?: string[] | undefined;
        nameserver?: string[] | undefined;
        'proxy-server-nameserver'?: string[] | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    } | undefined;
    guard?: {
      canaryCount?: number | undefined;
      canaryFailThreshold?: number | undefined;
      driftFailureThreshold?: number | undefined;
      retryTimeoutMs?: number | undefined;
    } | undefined;
    scoring?: {
      profile?: "latency" | "balanced" | "speed" | undefined;
    } | undefined;
  } | undefined;
  group?: {
    by?: "type" | "provider" | "region" | undefined;
    regionRules?: Record<string, string> | undefined;
  } | undefined;
}>, {
  test: {
    url: string;
    concurrency: number;
    engine: "mihomo" | "tcp";
    mihomoPath: string;
    mihomoPaths: {
      windows: string[];
      linux: string[];
    };
    timeout: number;
    cacheFingerprint: boolean;
  };
  outputDir: string;
  githubProxyConfig: string;
  downloadDir: string;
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
    type: "config" | "file" | "module";
    useTested: boolean;
    testBeforeGenerate: boolean;
    module?: string | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }>;
  incremental: {
    scheduler: {
      sampleRatio: number;
      fullRunEveryHours: number;
      goneAfterDays: number;
      resultTtlHours: number;
    };
    l0: {
      enabled: boolean;
      concurrency: number;
    };
    l1: {
      mode: "off" | "advisory" | "strict";
      concurrency: number;
      timeoutMs: number;
    };
    l2: {
      url: string;
      enabled: boolean;
      concurrency: number;
      timeoutMs: number;
      instances: number;
      batchSize: number;
      groupDelay: boolean;
      groupDelayTimeoutMs: number;
      groupDelayFallback: boolean;
      unifiedDelay: boolean;
      logLevel: "debug" | "info" | "error" | "silent" | "warning";
      dns?: {
        enable: boolean;
        'default-nameserver': string[];
        nameserver: string[];
        'proxy-server-nameserver': string[];
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    };
    guard: {
      canaryCount: number;
      canaryFailThreshold: number;
      driftFailureThreshold: number;
      retryTimeoutMs: number;
    };
    scoring: {
      profile: "latency" | "balanced" | "speed";
    };
    inputDir?: string | undefined;
    storeDir?: string | undefined;
    outputDir?: string | undefined;
  };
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
    concurrency?: number | undefined;
    engine?: "mihomo" | "tcp" | undefined;
    mihomoPath?: string | undefined;
    mihomoPaths?: {
      windows?: string[] | undefined;
      linux?: string[] | undefined;
    } | undefined;
    timeout?: number | undefined;
    cacheFingerprint?: boolean | undefined;
  } | undefined;
  outputDir?: string | undefined;
  githubProxyConfig?: string | undefined;
  downloadDir?: string | undefined;
  downloadUpdateInterval?: number | undefined;
  updateInterval?: number | undefined;
  sources?: Record<string, {
    type: "config" | "file" | "module";
    module?: string | undefined;
    useTested?: boolean | undefined;
    testBeforeGenerate?: boolean | undefined;
    method?: 2 | 1 | undefined;
    templateset?: string | number | undefined;
    mainConfig?: string | undefined;
    providersFile?: string | undefined;
    export?: string | undefined;
  }> | undefined;
  incremental?: {
    inputDir?: string | undefined;
    storeDir?: string | undefined;
    outputDir?: string | undefined;
    scheduler?: {
      sampleRatio?: number | undefined;
      fullRunEveryHours?: number | undefined;
      goneAfterDays?: number | undefined;
      resultTtlHours?: number | undefined;
    } | undefined;
    l0?: {
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
    } | undefined;
    l1?: {
      mode?: "off" | "advisory" | "strict" | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
    } | undefined;
    l2?: {
      url?: string | undefined;
      enabled?: boolean | undefined;
      concurrency?: number | undefined;
      timeoutMs?: number | undefined;
      instances?: number | undefined;
      batchSize?: number | undefined;
      groupDelay?: boolean | undefined;
      groupDelayTimeoutMs?: number | undefined;
      groupDelayFallback?: boolean | undefined;
      unifiedDelay?: boolean | undefined;
      logLevel?: "debug" | "info" | "error" | "silent" | "warning" | undefined;
      dns?: {
        enable?: boolean | undefined;
        ipv6?: boolean | undefined;
        'use-hosts'?: boolean | undefined;
        'default-nameserver'?: string[] | undefined;
        nameserver?: string[] | undefined;
        'proxy-server-nameserver'?: string[] | undefined;
        'direct-nameserver'?: string[] | undefined;
      } | undefined;
    } | undefined;
    guard?: {
      canaryCount?: number | undefined;
      canaryFailThreshold?: number | undefined;
      driftFailureThreshold?: number | undefined;
      retryTimeoutMs?: number | undefined;
    } | undefined;
    scoring?: {
      profile?: "latency" | "balanced" | "speed" | undefined;
    } | undefined;
  } | undefined;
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
    concurrency: number;
    timeout: number;
    target: string;
    expect: string;
  }, {
    concurrency?: number | undefined;
    timeout?: number | undefined;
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
    export: string;
    urlField: string;
    api: string;
  }, {
    name: string;
    type: "ts-array";
    export: string;
    api: string;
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
    export: string;
    urlField: string;
    api: string;
  })[];
  skipApiFailed: boolean;
  cacheFile: string;
  proxies: string[];
  latencyTest: {
    concurrency: number;
    timeout: number;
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
    export: string;
    api: string;
    urlField?: string | undefined;
  })[];
  updateInterval?: number | undefined;
  skipApiFailed?: boolean | undefined;
  cacheFile?: string | undefined;
  proxies?: string[] | undefined;
  latencyTest?: {
    concurrency?: number | undefined;
    timeout?: number | undefined;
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
type ProviderType = 'yaml' | 'base64';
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
  /** 覆盖本次测速并发数（增量测速映射到 incremental.l2.concurrency） */
  concurrency?: number;
  /** 覆盖本次测速超时（增量测速映射到 incremental.l2.timeoutMs） */
  timeout?: number;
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
declare function testProxies(config: Config, options?: TestOptions): Promise<TestSummary>;
/** 增量测速的节点状态。时间戳统一为 Unix 秒。 */
interface NodeState {
  fp: string;
  server: string;
  type: string;
  firstSeen: number;
  lastSeen: number;
  lastTest: number | null;
  lastOk: number | null;
  testCnt: number;
  okCnt: number;
  failStreak: number;
  delayEwma: number | null;
  speedEwma: number | null;
  nextTest: number;
  lastStage?: 'l0' | 'l1' | 'l2';
  lastError?: string;
}
interface StoreItem {
  fp: string;
  raw: ClashProxy;
}
interface NodeStore {
  load(): Promise<void>;
  get(fp: string): NodeState | undefined;
  all(): IterableIterator<NodeState>;
  getRaw(fp: string): ClashProxy | undefined;
  upsertMany(items: readonly StoreItem[], now: number): void;
  update(fp: string, patch: Partial<NodeState>): void;
  deleteMany(fps: readonly string[]): void;
  flush(): Promise<void>;
}
interface L0Rejected {
  fp: string;
  name: string;
  reason: string;
}
interface L0Accepted {
  fp: string;
  proxy: ClashProxy;
}
interface L0Result {
  accepted: L0Accepted[];
  rejected: L0Rejected[];
}
interface L1Item {
  fp: string;
  proxy: ClashProxy;
}
interface L1Outcome {
  fp: string;
  ok: boolean;
  latency?: number;
  error?: string;
  /** UDP 协议跳过 L1，直接进入 L2 */
  skipped?: boolean;
}
interface L1Result {
  /** 进入 L2 的节点：TCP 通过 + UDP 跳过 */
  next: L1Item[];
  outcomes: L1Outcome[];
}
interface L2Item {
  fp: string;
  proxy: ClashProxy;
  canary?: boolean;
}
interface L2Outcome {
  fp: string;
  ok: boolean;
  latency?: number;
  error?: string;
  skipped?: boolean;
}
interface SelectDueResult {
  due: NodeState[];
  sampled: NodeState[];
}
interface IncrementalSummary {
  source: string;
  inputDir: string;
  storeDir: string;
  outputDir: string;
  now: number;
  files: number;
  parsed: number;
  deduped: number;
  duplicates: number;
  due: number;
  sampled: number;
  canaries: number;
  environmentOk: boolean;
  driftEscalated: boolean;
  full: boolean;
  l0: {
    input: number;
    accepted: number;
    rejected: number;
  };
  l1: {
    input: number;
    passed: number;
    failed: number;
    udpSkipped: number;
    mode: 'off' | 'advisory' | 'strict';
  };
  l2: {
    input: number;
    ok: number;
    failed: number;
    skipped: number;
    engine: 'mihomo' | 'tcp';
  };
  exported: number;
  goneDeleted: number;
  elapsedMs: number;
  timingsMs: {
    prepare: number;
    l0: number;
    l1: number;
    l2: number;
    persistExport: number;
    total: number;
  };
  /** 写入 tested 快照后的文件摘要；未写 tested 时为空。 */
  tested?: TestSummary;
}
interface L0Options {
  concurrency?: number;
  supportedTypes?: ReadonlySet<string>;
}
declare function isBlockedAddress(address: string): boolean;
declare function l0Filter(items: readonly {
  fp: string;
  proxy: ClashProxy;
}[], options?: L0Options): Promise<L0Result>;
type ConnectFn = (host: string, port: number, timeout: number, signal?: AbortSignal) => Promise<number>;
interface L1Options {
  timeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
  connect?: ConnectFn;
}
/**
 * L1 TCP 预筛：
 * - UDP 协议不探测，直接进入 L2。
 * - 每个 TCP 节点独立探测，不再用同 server 的代表端口推断其他端口。
 */
declare function l1Filter(items: readonly L1Item[], options?: L1Options): Promise<L1Result>;
interface L2Options {
  mihomoPath: string;
  url: string;
  timeoutMs: number;
  concurrency: number;
  instances?: number;
  batchSize?: number;
  /** group delay 时是否把单批节点数限制到 concurrency；仅诊断时关闭。 */
  groupBatchCap?: boolean;
  groupDelay?: boolean;
  groupDelayTimeoutMs?: number;
  groupDelayFallback?: boolean;
  unifiedDelay?: boolean;
  logLevel?: string;
  dns?: Record<string, unknown>;
  signal?: AbortSignal;
  deps?: MihomoDeps;
}
interface L2TestDeps {
  /** 测试注入：替换 testWithMihomo */
  test?: (proxies: readonly ClashProxy[], options: {
    mihomoPath: string;
    url: string;
    timeout: number;
    concurrency: number;
    signal?: AbortSignal;
    testConfig?: {
      dns?: Record<string, unknown>;
      unifiedDelay?: boolean;
      logLevel?: string;
      groupDelay?: boolean;
      groupDelayTimeoutMs?: number;
      groupDelayFallback?: boolean;
    };
  }, deps?: MihomoDeps) => Promise<Array<{
    ok: boolean;
    latency?: number;
    error?: string;
    skipped?: boolean;
  }>>;
}
/**
 * L2：按 batchSize 分批，最多同时启动 instances 个 mihomo 进程。
 * 每个 batch 内部复用 tester/mihomo 的非法节点剔除与清理逻辑。
 */
declare function l2Test(items: readonly L2Item[], options: L2Options, deps?: L2TestDeps): Promise<L2Outcome[]>;
interface IncrementalDeps {
  mihomo?: MihomoDeps;
  connect?: ConnectFn;
  l2Test?: L2TestDeps['test'];
  tcpTest?: (proxies: readonly ClashProxy[], options: {
    timeout: number;
    concurrency: number;
    signal?: AbortSignal;
  }) => Promise<TestResult[]>;
  resolveMihomo?: (test: Config['test']) => {
    binary: string;
  } | null;
  random?: () => number;
}
interface IncrementalRunOptions {
  /** config.yaml 路径；与 configObject 二选一 */
  config?: string;
  /** 已解析并完成来源覆盖的配置；提供时不再读取 config.yaml */
  configObject?: Config;
  source?: string;
  inputDir?: string;
  storeDir?: string;
  outputDir?: string;
  limit?: number;
  full?: boolean;
  force?: boolean;
  sampleRatio?: number;
  lock?: boolean;
  now?: number;
  epoch?: number;
  /** 是否把结果写成 outputs/{source}/tested 兼容快照 */
  writeTested?: boolean;
  /** 覆盖 tested 目录 */
  testedDir?: string;
  signal?: AbortSignal;
  deps?: IncrementalDeps;
}
/** 统计旧 DNS-L0 / L1 预筛残留；当前静态 L0 拒绝不计入。 */
declare function countLegacyPrecheck(states: readonly NodeState[]): number;
declare function runIncremental(options: IncrementalRunOptions): Promise<IncrementalSummary>;
interface IncrementalTestOptions {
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
/**
 * Stage 3 的新入口：用增量 L0-L2 结果生成 tested 快照。
 * 保留旧 `testProxies` 的返回结构，供 pipeline / CFW 调用方复用。
 */
declare function runIncrementalTest(options: IncrementalTestOptions): Promise<TestSummary>;
/** 稳定序列化：对象 key 递归排序，数组保持原顺序。 */
declare function stableStringify(value: unknown): string;
/**
 * 增量缓存指纹。name 等不影响可用性的字段不参与；
 * 认证字段、传输参数、TLS 参数等全部参与，避免不同节点共用缓存。
 */
declare function fingerprint(proxy: ClashProxy): string;
interface FingerprintedProxy {
  fp: string;
  proxy: ClashProxy;
}
interface ReadNodpFile {
  /** 文件名去掉 `_nodp.yaml` 后缀后的 key */
  key: string;
  file: string;
  proxies: ClashProxy[];
}
interface ReadNodpResult {
  files: number;
  total: number;
  invalid: number;
  proxies: ClashProxy[];
  entries: ReadNodpFile[];
}
/** 读取目录下所有 `*_nodp.yaml`。解析失败的单个文件只记录 warning，不中断整轮。 */
declare function readNodpDir(dir: string, options?: {
  suffix?: string;
}): Promise<ReadNodpResult>;
/** 按增量指纹去重，保留首次出现的节点。 */
declare function dedupeByFingerprint(proxies: readonly ClashProxy[]): {
  items: FingerprintedProxy[];
  duplicates: number;
};
declare function successRate(state: Pick<NodeState, 'okCnt' | 'testCnt'>): number;
type NodeKind = 'NEW' | 'HOT' | 'WARM' | 'COLD' | 'DEAD' | 'GONE';
/**
 * 复测间隔（秒）。failStreak 越高退避越久，HOT 节点 1~2 小时，DEAD 上限 7 天。
 * random 可注入，抖动范围固定 ±20%。
 */
declare function nextInterval(failStreak: number, successRateValue: number, random?: () => number): number;
declare function nextTestAt(now: number, failStreak: number, successRateValue: number, random?: () => number): number;
declare function classify(state: NodeState, options?: {
  now?: number;
  goneAfterDays?: number;
}): NodeKind;
interface SelectDueOptions {
  now: number;
  sampleRatio: number;
  random?: () => number;
  /** 忽略 nextTest，全量校准 */
  full?: boolean;
}
/**
 * 选出本轮待测集合：所有到期节点 + 未到期节点中按比例随机抽样的漂移检测节点。
 * 到期节点不会再进入抽样集合。
 */
declare function selectDue(states: Iterable<NodeState>, options: SelectDueOptions): SelectDueResult;
type ScoreProfile = 'latency' | 'balanced' | 'speed';
declare const DEFAULT_SCORE_PROFILE: ScoreProfile;
declare const SCORE_VERSION = 2;
interface ScoreContext {
  /** 导出/排序时间（Unix 秒）；省略时不计算 lastOk 新鲜度衰减。 */
  now?: number;
  /** 结果 TTL，用于 lastOk 新鲜度衰减；默认 12 小时。 */
  resultTtlHours?: number;
}
declare const ewma: (previous: number | null, current: number, alpha?: number) => number;
/**
 * 旧延迟的置信度：
 * - failStreak 0/1/2/>=3 -> 1 / 0.5 / 0.2 / 0；
 * - 提供 now 时再乘 lastOk 新鲜度，旧结果越接近 TTL 上限，延迟分权重越低；
 * - 成功一次后 failStreak 归零，置信度恢复。
 */
declare function latencyConfidence(state: Pick<NodeState, 'failStreak' | 'lastOk'>, context?: ScoreContext): number;
/**
 * 综合评分：
 * - latency：L2 默认，缺失速度时对 stability/delay 权重重归一化；
 * - balanced：stability 0.4 + speed 0.3 + delay 0.3，速度缺失取 0.5；
 * - speed：L3 档，速度缺失时回退 latency，避免没有带宽数据时被中性分稀释。
 */
declare function scoreNode(state: NodeState, profile?: ScoreProfile, context?: ScoreContext): number;
interface CanaryOptions {
  /** 至少测过多少次才适合做金丝雀 */
  minTests?: number;
  /** 评分时间；传入后按 lastOk 新鲜度衰减旧延迟。 */
  now?: number;
  resultTtlHours?: number;
}
/** 从长期稳定节点中挑金丝雀，按评分降序。 */
declare function pickCanaries(states: Iterable<NodeState>, count: number, options?: CanaryOptions): NodeState[];
interface CanaryVerdict {
  total: number;
  failed: number;
  failureRate: number;
  environmentOk: boolean;
}
declare function canaryVerdict(results: readonly {
  ok: boolean;
  skipped?: boolean;
}[], threshold: number): CanaryVerdict;
interface ExportOptions {
  dir: string;
  now: number;
  resultTtlHours: number;
  minScore?: number;
  /** 评分档；默认 latency。 */
  scoreProfile?: ScoreProfile;
  /** 不参与测速、直接保留的节点（provider mode=skipTest）。 */
  bypass?: readonly {
    fp: string;
    proxy: ClashProxy;
  }[];
}
interface ExportedNode {
  fp: string;
  score: number;
  latencyConfidence: number;
  speedSource: 'missing' | 'measured';
  state: NodeState;
  proxy: ClashProxy;
}
interface ExportResult {
  count: number;
  yamlFile: string;
  jsonFile: string;
  summaryFile: string;
  scoreProfile: ScoreProfile;
  scoreVersion: number;
  measured: number;
  missing: number;
  averageLatencyConfidence: number;
  nodes: ExportedNode[];
}
declare function exportAvailable(store: NodeStore, options: ExportOptions): Promise<ExportResult>;
interface NodpMetaFile {
  version: 1;
  files: Record<string, Record<string, string>>;
}
type NodpMeta = NodpMetaFile['files'];
interface WriteTestedOptions {
  /** tested 目录 */
  dir: string;
  source: string;
  epoch?: number;
  /** Unix 秒，与增量缓存时间保持一致 */
  now: number;
  /** 结果复用时间 */
  resultTtlHours: number;
  config: Config;
  /** 实际使用的引擎 */
  engine: Engine;
  /** 请求的引擎（可能因内核缺失降级） */
  requestedEngine: Engine;
  testUrl?: string;
  timeoutMs: number;
  concurrency: number;
  force?: boolean;
  nodpFiles: readonly ReadNodpFile[];
  nodpMeta: NodpMeta;
  store: NodeStore;
  /** available.json 路径，用于报告中的对比信息 */
  availableFile?: string;
  /** 与 available.json 一致的导出节点（含 score/state） */
  availableNodes?: ReadonlyMap<string, ExportedNode>;
  /** 与 `available.yaml` 一致的可用节点集合；提供时不再单独判断状态 */
  availableFps?: ReadonlySet<string>;
  /** 本轮被引擎跳过的节点（例如 TCP 无法测试 UDP 协议） */
  skippedFps?: ReadonlySet<string>;
  signal?: AbortSignal;
  generatedAt?: string;
}
interface WriteTestedResult {
  dir: string;
  summary: TestSummary;
}
/**
 * 把增量测速结果写成与旧 Stage 3 兼容的 tested 快照。
 *
 * - 每个 `{key}_nodp.yaml` 对应一个 `{key}_tested.yaml`
 * - 只输出缓存中仍可用（lastOk 在 TTL 内且未连续失败）的节点
 * - provider mode=skipTest 的节点不测速，按原顺序追加
 * - manifest 最后写入；失败/取消时不提交
 */
declare function writeTestedSnapshot(options: WriteTestedOptions): Promise<WriteTestedResult>;
declare abstract class BaseNodeStore implements NodeStore {
  protected readonly states: Map<string, NodeState>;
  protected readonly nodes: Map<string, ClashProxy>;
  protected statesDirty: boolean;
  protected nodesDirty: boolean;
  abstract load(): Promise<void>;
  abstract flush(): Promise<void>;
  get(fp: string): NodeState | undefined;
  all(): IterableIterator<NodeState>;
  getRaw(fp: string): ClashProxy | undefined;
  upsertMany(items: readonly StoreItem[], now: number): void;
  update(fp: string, patch: Partial<NodeState>): void;
  deleteMany(fps: readonly string[]): void;
  protected markClean(): void;
  protected hasDirty(): boolean;
}
interface JsonNodeStoreOptions {
  /** 测试或特殊场景可关闭 .bak 备份 */
  backup?: boolean;
}
declare class JsonNodeStore extends BaseNodeStore {
  readonly dir: string;
  private readonly backup;
  constructor(dir: string, options?: JsonNodeStoreOptions);
  load(): Promise<void>;
  flush(): Promise<void>;
}
declare class MemoryNodeStore extends BaseNodeStore {
  load(): Promise<void>;
  flush(): Promise<void>;
}
declare class StoreLockTimeoutError extends Error {
  readonly code = "ELOCKTIMEOUT";
  constructor(file: string);
}
export { Source as $, l1Filter as A, TestFileSummary as B, IncrementalTestOptions as C, countLegacyPrecheck as D, IncrementalRunOptions as E, L1Result as F, TestResult as G, TestSummary as H, L2Outcome as I, Config as J, ClashProxy as K, NodeState as L, l0Filter as M, IncrementalSummary as N, runIncremental as O, L0Result as P, ProviderMode as Q, NodeStore as R, stableStringify as S, IncrementalDeps as T, testProxies as U, TestOptions as V, Engine as W, GroupBy as X, GithubProxyConfig as Y, Provider as Z, nextTestAt as _, exportAvailable as a, readNodpDir as b, DEFAULT_SCORE_PROFILE as c, ewma as d, latencyConfidence as f, nextInterval as g, classify as h, writeTestedSnapshot as i, isBlockedAddress as j, l2Test as k, SCORE_VERSION as l, selectDue as m, MemoryNodeStore as n, canaryVerdict as o, scoreNode as p, ProviderType as q, JsonNodeStore as r, pickCanaries as s, StoreLockTimeoutError as t, ScoreProfile as u, successRate as v, runIncrementalTest as w, fingerprint as x, dedupeByFingerprint as y, SelectDueResult as z };