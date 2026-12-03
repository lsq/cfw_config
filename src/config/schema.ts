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

export const SourceSchema = z
  .object({
    type: z.enum(['config', 'flclash', 'file']),
    useTested: z.boolean().default(false),
    testBeforeGenerate: z.boolean().default(false),
    method: z.union([z.literal(1), z.literal(2)]).optional(),
    templateset: z
      .union([z.string().min(1), z.number().int().positive()])
      .optional(),
    mainConfig: z.string().min(1).optional(),
    providersFile: z.string().min(1).optional(),
  })
  .superRefine((source, ctx) => {
    if (source.type === 'file' && !source.providersFile) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['providersFile'],
        message: 'type: file 时必须配置 providersFile',
      });
    }
  });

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
