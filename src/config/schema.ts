import { z } from 'zod';

/** 默认测速目标：GitHub 官方 gitignore 仓库里一个稳定的小文件（内容含 node_modules）。 */
export const DEFAULT_LATENCY_TARGET =
  'https://raw.githubusercontent.com/github/gitignore/main/Node.gitignore';
export const DEFAULT_LATENCY_EXPECT = 'node_modules';

/* ───────────── config.yaml ───────────── */

const urlList = z
  .union([z.string().url(), z.array(z.string().url()).min(1)])
  .transform((v) => (Array.isArray(v) ? v : [v]));

const MihomoPathsSchema = z
  .object({
    windows: z.array(z.string().min(1)).default([]),
    linux: z.array(z.string().min(1)).default([]),
  })
  .default({});

/** 增量 L2 专用 DNS；只允许测试需要的字段，不继承 CFW 的 fix.dns。 */
const IncrementalDnsSchema = z
  .object({
    enable: z.boolean().default(true),
    ipv6: z.boolean().optional(),
    'use-hosts': z.boolean().optional(),
    'default-nameserver': z.array(z.string().min(1)).default([]),
    nameserver: z.array(z.string().min(1)).default([]),
    'proxy-server-nameserver': z.array(z.string().min(1)).default([]),
    'direct-nameserver': z.array(z.string().min(1)).optional(),
  })
  .default({});

export const ProviderModeSchema = z
  .enum(['normal', 'skipTest', 'unused'])
  .default('normal');

export const ProviderSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['yaml', 'base64']),
  url: urlList,
  mode: ProviderModeSchema,
  /** method 1 的主配置来源；可被 sources.<id>.mainConfig 覆盖 */
  main: z.boolean().optional(),
});

export const ProviderListSchema = z
  .array(ProviderSchema)
  .min(1)
  .superRefine((providers, ctx) => {
    const seen = new Set<string>();
    providers.forEach((provider, index) => {
      if (seen.has(provider.name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [index, 'name'],
          message: `provider name 重复: ${provider.name}`,
        });
      }
      seen.add(provider.name);
    });
  });

const isLocalModulePath = (value: string): boolean =>
  !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || /^[A-Za-z]:[\\/]/.test(value);

export const SourceSchema = z
  .object({
    type: z.enum(['config', 'file', 'module']),
    useTested: z.boolean().default(false),
    testBeforeGenerate: z.boolean().default(false),
    method: z.union([z.literal(1), z.literal(2)]).optional(),
    templateset: z
      .union([z.string().min(1), z.number().int().positive()])
      .optional(),
    mainConfig: z.string().min(1).optional(),
    providersFile: z.string().min(1).optional(),
    /** type: module 时的本地模块路径，相对 config.yaml 所在目录解析 */
    module: z.string().min(1).optional(),
    /** type: module 时要调用的导出函数名 */
    export: z.string().min(1).optional(),
  })
  .superRefine((source, ctx) => {
    if (source.type === 'file' && !source.providersFile) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['providersFile'],
        message: 'type: file 时必须配置 providersFile',
      });
    }
    if (source.type === 'module') {
      if (!source.module) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['module'],
          message: 'type: module 时必须配置 module',
        });
      } else if (!isLocalModulePath(source.module)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['module'],
          message: 'module 必须是本地文件路径，不能是远程地址',
        });
      }
      if (!source.export) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['export'],
          message: 'type: module 时必须配置 export',
        });
      }
    }
  });

export const IncrementalSchema = z
  .object({
    /** 输入目录；省略时按 source 推导为 outputs/{source}/nodp */
    inputDir: z.string().min(1).optional(),
    /** 缓存目录；省略时按 source 推导为 outputs/{source}/incremental */
    storeDir: z.string().min(1).optional(),
    /** 导出目录；省略时为 <storeDir>/available */
    outputDir: z.string().min(1).optional(),
    scheduler: z
      .object({
        sampleRatio: z.number().min(0).max(1).default(0.08),
        fullRunEveryHours: z.number().positive().default(24),
        goneAfterDays: z.number().positive().default(7),
        resultTtlHours: z.number().positive().default(12),
      })
      .default({}),
    l0: z
      .object({
        enabled: z.boolean().default(true),
        concurrency: z.number().int().positive().default(100),
      })
      .default({}),
    l1: z
      .object({
        /** off：全部直接进 L2；advisory：L1 只提供顺序提示；strict：L1 失败直接淘汰。 */
        mode: z.enum(['off', 'advisory', 'strict']).default('advisory'),
        concurrency: z.number().int().positive().default(800),
        timeoutMs: z.number().int().positive().default(1500),
      })
      .default({}),
    l2: z
      .object({
        enabled: z.boolean().default(true),
        url: z.string().url().default('http://www.gstatic.com/generate_204'),
        timeoutMs: z.number().int().positive().default(5000),
        concurrency: z.number().int().positive().default(200),
        instances: z.number().int().positive().default(2),
        batchSize: z.number().int().positive().default(800),
        /** 优先使用 /group/{name}/delay；失败时自动回退逐节点延迟测试。 */
        groupDelay: z.boolean().default(true),
        groupDelayTimeoutMs: z.number().int().positive().default(120_000),
        /** group delay 未返回结果的节点，用逐节点 /proxies/{name}/delay 确认。 */
        groupDelayFallback: z.boolean().default(true),
        unifiedDelay: z.boolean().default(true),
        logLevel: z
          .enum(['silent', 'error', 'warning', 'info', 'debug'])
          .default('silent'),
        dns: IncrementalDnsSchema.optional(),
      })
      .default({}),
    guard: z
      .object({
        canaryCount: z.number().int().nonnegative().default(15),
        canaryFailThreshold: z.number().min(0).max(1).default(0.5),
        driftFailureThreshold: z.number().min(0).max(1).default(0.2),
        /** 0 表示关闭 HOT 节点二次确认 */
        retryTimeoutMs: z.number().int().nonnegative().default(5000),
      })
      .default({}),
    scoring: z
      .object({
        /** L2 默认 latency；balanced 保留原公式；speed 预留给 L3。 */
        profile: z.enum(['latency', 'balanced', 'speed']).default('latency'),
      })
      .default({}),
  })
  .default({});

export const ConfigSchema = z
  .object({
    githubProxyConfig: z.string().default('./githubProxy.yaml'),
    downloadDir: z.string().default('./downloads'),
    outputDir: z.string().default('./outputs'),
    /** provider 下载文件的复用时间（毫秒）；0 表示每次都重新下载 */
    downloadUpdateInterval: z.number().int().nonnegative().default(0),
    /** Stage 3 节点测速结果复用时间（毫秒）；0 表示每次都重新测速 */
    updateInterval: z.number().int().nonnegative().default(0),
    providers: ProviderListSchema,
    /** CFW 来源配置；custom / flClashNode / jiedian 等 */
    sources: z.record(SourceSchema).default({}),
    /** 增量测速库配置（L0-L2） */
    incremental: IncrementalSchema,
    group: z
      .object({
        by: z.enum(['provider', 'region', 'type']).default('provider'),
        regionRules: z.record(z.string()).optional(),
      })
      .default({}),
    test: z
      .object({
        engine: z.enum(['mihomo', 'tcp']).default('mihomo'),
        mihomoPath: z.string().default('mihomo'),
        /** 按平台优先尝试的内核路径；都不可用时再回退 mihomoPath / PATH */
        mihomoPaths: MihomoPathsSchema,
        url: z.string().url().default('https://www.gstatic.com/generate_204'),
        timeout: z.number().int().positive().default(5000),
        concurrency: z.number().int().positive().default(50),
        /** 是否用 _nodp.yaml 内容 fingerprint 作为测速缓存有效性依据 */
        cacheFingerprint: z.boolean().default(true),
      })
      .default({}),
  })
  .superRefine((cfg, ctx) => {
    for (const [sourceId, source] of Object.entries(cfg.sources)) {
      if (
        sourceId === '.' ||
        sourceId === '..' ||
        !/^[A-Za-z0-9._-]+$/.test(sourceId)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['sources', sourceId],
          message: `source id 只能包含字母、数字、点、下划线、短横线: ${sourceId}`,
        });
      }
      if (source.type === 'config' && cfg.providers.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['sources', sourceId],
          message: 'type: config 的 source 需要 config.yaml.providers 非空',
        });
      }
    }
  });

export type Config = z.infer<typeof ConfigSchema>;
export type Provider = Config['providers'][number];
export type ProviderMode = Provider['mode'];
export type Source = Config['sources'][string];
export type SourceType = Source['type'];
export type GroupBy = Config['group']['by'];
export type IncrementalConfig = Config['incremental'];

/** 测试和外部构造 Config 时使用的完整增量默认值。 */
export const DEFAULT_INCREMENTAL: IncrementalConfig = {
  scheduler: {
    sampleRatio: 0.08,
    fullRunEveryHours: 24,
    goneAfterDays: 7,
    resultTtlHours: 12,
  },
  l0: {
    enabled: true,
    concurrency: 100,
  },
  l1: {
    mode: 'advisory',
    concurrency: 800,
    timeoutMs: 1500,
  },
  l2: {
    enabled: true,
    url: 'http://www.gstatic.com/generate_204',
    timeoutMs: 5000,
    concurrency: 200,
    instances: 2,
    batchSize: 800,
    groupDelay: true,
    groupDelayTimeoutMs: 120_000,
    groupDelayFallback: true,
    unifiedDelay: true,
    logLevel: 'silent',
  },
  guard: {
    canaryCount: 15,
    canaryFailThreshold: 0.5,
    driftFailureThreshold: 0.2,
    retryTimeoutMs: 5000,
  },
  scoring: {
    profile: 'latency',
  },
};

/* ───────────── githubProxy.yaml ───────────── */

const sourceBase = {
  name: z.string().min(1),
  api: z.string().url(),
};

export const JsonSourceSchema = z.object({
  ...sourceBase,
  type: z.literal('json'),
  /** 响应 JSON 里数组的路径，如 `mirrors`、`data.list`；空串表示根就是数组 */
  path: z.string().default(''),
  urlField: z.string().min(1),
  statusField: z.string().optional(),
  /** statusField 的值落在这个集合里才算成功（大小写不敏感，按字符串比较） */
  okValues: z
    .array(z.union([z.string(), z.number(), z.boolean()]))
    .default(['ok', 'success']),
  latencyField: z.string().default('latency'),
});

export const TsArraySourceSchema = z.object({
  ...sourceBase,
  type: z.literal('ts-array'),
  export: z.string().min(1),
  urlField: z.string().default('value'),
});

export const GithubProxyConfigSchema = z.object({
  skipApiFailed: z.boolean().default(true),
  /** JSON/ts 源结果缓存时间（毫秒）；0 表示不缓存 */
  updateInterval: z.number().int().nonnegative().default(0),
  /** 缓存文件，相对 githubProxy.yaml 所在目录 */
  cacheFile: z.string().min(1).default('./githubProxy.cache.json'),
  proxies: z.array(z.string().min(1)).default([]),
  /**
   * 兜底代理前缀：候选为空或本轮全部测速失败时返回它。
   * null（默认）表示不兜底，返回空数组。
   */
  fallback: z.string().url().nullable().default(null),
  /** 增量调度与评分；全部有默认值，旧配置无需修改 */
  scheduler: z
    .object({
      /** 未到期代理的漂移抽样比例 */
      sampleRatio: z.number().min(0).max(1).default(0.1),
      /** 定期全量校准间隔（小时） */
      fullRunEveryHours: z.number().positive().default(24),
      /** 超过该天数未出现在候选里的代理从缓存删除 */
      goneAfterDays: z.number().positive().default(7),
      /** 排序输出时 lastOk 的保质期（小时） */
      resultTtlHours: z.number().positive().default(12),
    })
    .default({}),
  guard: z
    .object({
      /** 每轮强制重测的稳定代理数量 */
      canaryCount: z.number().int().nonnegative().default(3),
      /** 金丝雀失败率超过该值则判定本轮环境异常，丢弃失败记录 */
      canaryFailThreshold: z.number().min(0).max(1).default(0.5),
      /** HOT 代理首次失败时的二次确认超时（毫秒）；0 表示不重试 */
      retryTimeoutMs: z.number().int().nonnegative().default(8000),
    })
    .default({}),
  scoring: z
    .object({
      profile: z.enum(['latency']).default('latency'),
    })
    .default({}),
  latencyTest: z
    .object({
      target: z.string().url().default(DEFAULT_LATENCY_TARGET),
      /** 响应体必须包含的字符串，用来识别「200 但内容被改写」的代理；空串表示不检查 */
      expect: z.string().default(DEFAULT_LATENCY_EXPECT),
      timeout: z.number().int().positive().default(5000),
      concurrency: z.number().int().positive().default(20),
    })
    .default({}),
  providers: z
    .array(
      z.discriminatedUnion('type', [JsonSourceSchema, TsArraySourceSchema])
    )
    .min(1),
});

export type GithubProxyConfig = z.infer<typeof GithubProxyConfigSchema>;
export type GithubProxySource = GithubProxyConfig['providers'][number];
export type JsonSource = z.infer<typeof JsonSourceSchema>;
export type TsArraySource = z.infer<typeof TsArraySourceSchema>;
