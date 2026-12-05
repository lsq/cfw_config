import { readFile } from "node:fs/promises";
import path from "node:path";
import { load } from "js-yaml";
import { ZodError, z } from "zod";
// src/config/schema.ts
/** 默认测速目标：GitHub 官方 gitignore 仓库里一个稳定的小文件（内容含 node_modules）。 */
const DEFAULT_LATENCY_TARGET = "https://raw.githubusercontent.com/github/gitignore/main/Node.gitignore";
const DEFAULT_LATENCY_EXPECT = "node_modules";
const urlList = z.union([z.string().url(), z.array(z.string().url()).min(1)]).transform((v) => Array.isArray(v) ? v : [v]);
const MihomoPathsSchema = z.object({
	windows: z.array(z.string().min(1)).default([]),
	linux: z.array(z.string().min(1)).default([])
}).default({});
/** 增量 L2 专用 DNS；只允许测试需要的字段，不继承 CFW 的 fix.dns。 */
const IncrementalDnsSchema = z.object({
	enable: z.boolean().default(true),
	ipv6: z.boolean().optional(),
	"use-hosts": z.boolean().optional(),
	"default-nameserver": z.array(z.string().min(1)).default([]),
	nameserver: z.array(z.string().min(1)).default([]),
	"proxy-server-nameserver": z.array(z.string().min(1)).default([]),
	"direct-nameserver": z.array(z.string().min(1)).optional()
}).default({});
const ProviderModeSchema = z.enum([
	"normal",
	"skipTest",
	"unused"
]).default("normal");
const ProviderSchema = z.object({
	name: z.string().min(1),
	type: z.enum(["yaml", "base64"]),
	url: urlList,
	mode: ProviderModeSchema,
	/** method 1 的主配置来源；可被 sources.<id>.mainConfig 覆盖 */
	main: z.boolean().optional()
});
const ProviderListSchema = z.array(ProviderSchema).min(1).superRefine((providers, ctx) => {
	const seen = /* @__PURE__ */ new Set();
	providers.forEach((provider, index) => {
		if (seen.has(provider.name)) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			path: [index, "name"],
			message: `provider name 重复: ${provider.name}`
		});
		seen.add(provider.name);
	});
});
const isLocalModulePath = (value) => !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || /^[A-Za-z]:[\\/]/.test(value);
const SourceSchema = z.object({
	type: z.enum([
		"config",
		"file",
		"module"
	]),
	useTested: z.boolean().default(false),
	testBeforeGenerate: z.boolean().default(false),
	method: z.union([z.literal(1), z.literal(2)]).optional(),
	templateset: z.union([z.string().min(1), z.number().int().positive()]).optional(),
	mainConfig: z.string().min(1).optional(),
	providersFile: z.string().min(1).optional(),
	/** type: module 时的本地模块路径，相对 config.yaml 所在目录解析 */
	module: z.string().min(1).optional(),
	/** type: module 时要调用的导出函数名 */
	export: z.string().min(1).optional()
}).superRefine((source, ctx) => {
	if (source.type === "file" && !source.providersFile) ctx.addIssue({
		code: z.ZodIssueCode.custom,
		path: ["providersFile"],
		message: "type: file 时必须配置 providersFile"
	});
	if (source.type === "module") {
		if (!source.module) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			path: ["module"],
			message: "type: module 时必须配置 module"
		});
		else if (!isLocalModulePath(source.module)) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			path: ["module"],
			message: "module 必须是本地文件路径，不能是远程地址"
		});
		if (!source.export) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			path: ["export"],
			message: "type: module 时必须配置 export"
		});
	}
});
const IncrementalSchema = z.object({
	/** 输入目录；省略时按 source 推导为 outputs/{source}/nodp */
	inputDir: z.string().min(1).optional(),
	/** 缓存目录；省略时按 source 推导为 outputs/{source}/incremental */
	storeDir: z.string().min(1).optional(),
	/** 导出目录；省略时为 <storeDir>/available */
	outputDir: z.string().min(1).optional(),
	scheduler: z.object({
		sampleRatio: z.number().min(0).max(1).default(.08),
		fullRunEveryHours: z.number().positive().default(24),
		goneAfterDays: z.number().positive().default(7),
		resultTtlHours: z.number().positive().default(12)
	}).default({}),
	l0: z.object({
		enabled: z.boolean().default(true),
		concurrency: z.number().int().positive().default(100)
	}).default({}),
	l1: z.object({
		/** off：全部直接进 L2；advisory：L1 只提供顺序提示；strict：L1 失败直接淘汰。 */
		mode: z.enum([
			"off",
			"advisory",
			"strict"
		]).default("advisory"),
		concurrency: z.number().int().positive().default(800),
		timeoutMs: z.number().int().positive().default(1500)
	}).default({}),
	l2: z.object({
		enabled: z.boolean().default(true),
		url: z.string().url().default("http://www.gstatic.com/generate_204"),
		timeoutMs: z.number().int().positive().default(5e3),
		concurrency: z.number().int().positive().default(200),
		instances: z.number().int().positive().default(2),
		batchSize: z.number().int().positive().default(800),
		/** 优先使用 /group/{name}/delay；失败时自动回退逐节点延迟测试。 */
		groupDelay: z.boolean().default(true),
		groupDelayTimeoutMs: z.number().int().positive().default(12e4),
		/** group delay 未返回结果的节点，用逐节点 /proxies/{name}/delay 确认。 */
		groupDelayFallback: z.boolean().default(true),
		unifiedDelay: z.boolean().default(true),
		logLevel: z.enum([
			"silent",
			"error",
			"warning",
			"info",
			"debug"
		]).default("silent"),
		dns: IncrementalDnsSchema.optional()
	}).default({}),
	guard: z.object({
		canaryCount: z.number().int().nonnegative().default(15),
		canaryFailThreshold: z.number().min(0).max(1).default(.5),
		driftFailureThreshold: z.number().min(0).max(1).default(.2),
		/** 0 表示关闭 HOT 节点二次确认 */
		retryTimeoutMs: z.number().int().nonnegative().default(5e3)
	}).default({}),
	scoring: z.object({ 
	/** L2 默认 latency；balanced 保留原公式；speed 预留给 L3。 */
profile: z.enum([
		"latency",
		"balanced",
		"speed"
	]).default("latency") }).default({})
}).default({});
const ConfigSchema = z.object({
	githubProxyConfig: z.string().default("./githubProxy.yaml"),
	downloadDir: z.string().default("./downloads"),
	outputDir: z.string().default("./outputs"),
	/** provider 下载文件的复用时间（毫秒）；0 表示每次都重新下载 */
	downloadUpdateInterval: z.number().int().nonnegative().default(0),
	/** Stage 3 节点测速结果复用时间（毫秒）；0 表示每次都重新测速 */
	updateInterval: z.number().int().nonnegative().default(0),
	providers: ProviderListSchema,
	/** CFW 来源配置；custom / flClashNode / jiedian 等 */
	sources: z.record(SourceSchema).default({}),
	/** 增量测速库配置（L0-L2） */
	incremental: IncrementalSchema,
	group: z.object({
		by: z.enum([
			"provider",
			"region",
			"type"
		]).default("provider"),
		regionRules: z.record(z.string()).optional()
	}).default({}),
	test: z.object({
		engine: z.enum(["mihomo", "tcp"]).default("mihomo"),
		mihomoPath: z.string().default("mihomo"),
		/** 按平台优先尝试的内核路径；都不可用时再回退 mihomoPath / PATH */
		mihomoPaths: MihomoPathsSchema,
		url: z.string().url().default("https://www.gstatic.com/generate_204"),
		timeout: z.number().int().positive().default(5e3),
		concurrency: z.number().int().positive().default(50),
		/** 是否用 _nodp.yaml 内容 fingerprint 作为测速缓存有效性依据 */
		cacheFingerprint: z.boolean().default(true)
	}).default({})
}).superRefine((cfg, ctx) => {
	for (const [sourceId, source] of Object.entries(cfg.sources)) {
		if (sourceId === "." || sourceId === ".." || !/^[A-Za-z0-9._-]+$/.test(sourceId)) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			path: ["sources", sourceId],
			message: `source id 只能包含字母、数字、点、下划线、短横线: ${sourceId}`
		});
		if (source.type === "config" && cfg.providers.length === 0) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			path: ["sources", sourceId],
			message: "type: config 的 source 需要 config.yaml.providers 非空"
		});
	}
});
const sourceBase = {
	name: z.string().min(1),
	api: z.string().url()
};
const JsonSourceSchema = z.object({
	...sourceBase,
	type: z.literal("json"),
	/** 响应 JSON 里数组的路径，如 `mirrors`、`data.list`；空串表示根就是数组 */
	path: z.string().default(""),
	urlField: z.string().min(1),
	statusField: z.string().optional(),
	/** statusField 的值落在这个集合里才算成功（大小写不敏感，按字符串比较） */
	okValues: z.array(z.union([
		z.string(),
		z.number(),
		z.boolean()
	])).default(["ok", "success"]),
	latencyField: z.string().default("latency")
});
const TsArraySourceSchema = z.object({
	...sourceBase,
	type: z.literal("ts-array"),
	export: z.string().min(1),
	urlField: z.string().default("value")
});
const GithubProxyConfigSchema = z.object({
	skipApiFailed: z.boolean().default(true),
	/** JSON/ts 源结果缓存时间（毫秒）；0 表示不缓存 */
	updateInterval: z.number().int().nonnegative().default(0),
	/** 缓存文件，相对 githubProxy.yaml 所在目录 */
	cacheFile: z.string().min(1).default("./githubProxy.cache.json"),
	proxies: z.array(z.string().min(1)).default([]),
	latencyTest: z.object({
		target: z.string().url().default(DEFAULT_LATENCY_TARGET),
		/** 响应体必须包含的字符串，用来识别「200 但内容被改写」的代理；空串表示不检查 */
		expect: z.string().default(DEFAULT_LATENCY_EXPECT),
		timeout: z.number().int().positive().default(5e3),
		concurrency: z.number().int().positive().default(20)
	}).default({}),
	providers: z.array(z.discriminatedUnion("type", [JsonSourceSchema, TsArraySourceSchema])).min(1)
});
// src/config/load.ts
function formatZodError(e, file) {
	return `配置文件校验失败 ${file}\n${e.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")}`;
}
async function readYaml(file) {
	let text;
	try {
		text = await readFile(file, "utf8");
	} catch (e) {
		throw new Error(`无法读取配置文件 ${file}: ${e.message}`);
	}
	return load(text, { json: true });
}
function parseWith(schema, raw, file) {
	try {
		return schema.parse(raw);
	} catch (e) {
		if (e instanceof ZodError) throw new Error(formatZodError(e, file));
		throw e;
	}
}
/**
* 读取 config.yaml。其中的相对路径按「配置文件所在目录」解析，返回的路径均为绝对路径。
*/
async function loadConfig(configPath) {
	const abs = path.resolve(configPath);
	const config = parseWith(ConfigSchema, await readYaml(abs), abs);
	const base = path.dirname(abs);
	const resolveMihomoPath = (value) => /[\\/]/.test(value) ? path.resolve(base, value) : value;
	const mihomoPath = resolveMihomoPath(config.test.mihomoPath);
	const mihomoPaths = {
		windows: config.test.mihomoPaths.windows.map(resolveMihomoPath),
		linux: config.test.mihomoPaths.linux.map(resolveMihomoPath)
	};
	const resolveOptionalPath = (value) => value ? path.resolve(base, value) : void 0;
	const incrementalInputDir = resolveOptionalPath(config.incremental.inputDir);
	const incrementalStoreDir = resolveOptionalPath(config.incremental.storeDir);
	const incrementalOutputDir = resolveOptionalPath(config.incremental.outputDir);
	return {
		...config,
		githubProxyConfig: path.resolve(base, config.githubProxyConfig),
		downloadDir: path.resolve(base, config.downloadDir),
		outputDir: path.resolve(base, config.outputDir),
		sources: Object.fromEntries(Object.entries(config.sources).map(([id, source]) => [id, {
			...source,
			...source.providersFile ? { providersFile: path.resolve(base, source.providersFile) } : {},
			...source.mainConfig ? { mainConfig: path.resolve(base, source.mainConfig) } : {},
			...source.module ? { module: path.resolve(base, source.module) } : {}
		}])),
		incremental: {
			...config.incremental,
			...incrementalInputDir ? { inputDir: incrementalInputDir } : {},
			...incrementalStoreDir ? { storeDir: incrementalStoreDir } : {},
			...incrementalOutputDir ? { outputDir: incrementalOutputDir } : {}
		},
		test: {
			...config.test,
			mihomoPath,
			mihomoPaths
		}
	};
}
async function loadGithubProxyConfig(file) {
	const abs = path.resolve(file);
	const config = parseWith(GithubProxyConfigSchema, await readYaml(abs), abs);
	return {
		...config,
		cacheFile: path.resolve(path.dirname(abs), config.cacheFile)
	};
}
export { loadGithubProxyConfig as n, ProviderListSchema as r, loadConfig as t };
