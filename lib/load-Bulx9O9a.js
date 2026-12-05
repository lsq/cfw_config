// \0rolldown/runtime.js
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __exportAll = (all, flags) => {
	let target = Object.setPrototypeOf({}, null);
	for (var name in all) __defProp(target, name, {
		get: all[name],
		enumerable: true
	});
	if (!(flags & 1)) __defProp(target, Symbol.toStringTag, { value: "Module" });
	return flags & 2 ? target : Object.preventExtensions(target);
};
var __copyProps = (to, from, except, desc) => {
	if (from && typeof from === "object" || typeof from === "function") {
		for (let key of __getOwnPropNames(from)) if (!__hasOwnProp.call(to, key) && key !== except) {
			desc = __getOwnPropDesc(from, key);
			__defProp(to, key, {
				get: desc && desc.get && !desc.configurable ? desc.get : () => from[key],
				enumerable: !desc || desc.enumerable
			});
		}
	}
	return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
	value: mod,
	enumerable: true
}) : target, mod));
let node_fs_promises = require("node:fs/promises");
let node_path = require("node:path");
let js_yaml = require("js-yaml");
let zod = require("zod");
node_path = __toESM(node_path, 1);
// src/config/schema.ts
/** 默认测速目标：GitHub 官方 gitignore 仓库里一个稳定的小文件（内容含 node_modules）。 */
const DEFAULT_LATENCY_TARGET = "https://raw.githubusercontent.com/github/gitignore/main/Node.gitignore";
const DEFAULT_LATENCY_EXPECT = "node_modules";
const urlList = zod.z.union([zod.z.string().url(), zod.z.array(zod.z.string().url()).min(1)]).transform((v) => Array.isArray(v) ? v : [v]);
const MihomoPathsSchema = zod.z.object({
	windows: zod.z.array(zod.z.string().min(1)).default([]),
	linux: zod.z.array(zod.z.string().min(1)).default([])
}).default({});
/** 增量 L2 专用 DNS；只允许测试需要的字段，不继承 CFW 的 fix.dns。 */
const IncrementalDnsSchema = zod.z.object({
	enable: zod.z.boolean().default(true),
	ipv6: zod.z.boolean().optional(),
	"use-hosts": zod.z.boolean().optional(),
	"default-nameserver": zod.z.array(zod.z.string().min(1)).default([]),
	nameserver: zod.z.array(zod.z.string().min(1)).default([]),
	"proxy-server-nameserver": zod.z.array(zod.z.string().min(1)).default([]),
	"direct-nameserver": zod.z.array(zod.z.string().min(1)).optional()
}).default({});
const ProviderModeSchema = zod.z.enum([
	"normal",
	"skipTest",
	"unused"
]).default("normal");
const ProviderSchema = zod.z.object({
	name: zod.z.string().min(1),
	type: zod.z.enum(["yaml", "base64"]),
	url: urlList,
	mode: ProviderModeSchema,
	/** method 1 的主配置来源；可被 sources.<id>.mainConfig 覆盖 */
	main: zod.z.boolean().optional()
});
const ProviderListSchema = zod.z.array(ProviderSchema).min(1).superRefine((providers, ctx) => {
	const seen = /* @__PURE__ */ new Set();
	providers.forEach((provider, index) => {
		if (seen.has(provider.name)) ctx.addIssue({
			code: zod.z.ZodIssueCode.custom,
			path: [index, "name"],
			message: `provider name 重复: ${provider.name}`
		});
		seen.add(provider.name);
	});
});
const isLocalModulePath = (value) => !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || /^[A-Za-z]:[\\/]/.test(value);
const SourceSchema = zod.z.object({
	type: zod.z.enum([
		"config",
		"file",
		"module"
	]),
	useTested: zod.z.boolean().default(false),
	testBeforeGenerate: zod.z.boolean().default(false),
	method: zod.z.union([zod.z.literal(1), zod.z.literal(2)]).optional(),
	templateset: zod.z.union([zod.z.string().min(1), zod.z.number().int().positive()]).optional(),
	mainConfig: zod.z.string().min(1).optional(),
	providersFile: zod.z.string().min(1).optional(),
	/** type: module 时的本地模块路径，相对 config.yaml 所在目录解析 */
	module: zod.z.string().min(1).optional(),
	/** type: module 时要调用的导出函数名 */
	export: zod.z.string().min(1).optional()
}).superRefine((source, ctx) => {
	if (source.type === "file" && !source.providersFile) ctx.addIssue({
		code: zod.z.ZodIssueCode.custom,
		path: ["providersFile"],
		message: "type: file 时必须配置 providersFile"
	});
	if (source.type === "module") {
		if (!source.module) ctx.addIssue({
			code: zod.z.ZodIssueCode.custom,
			path: ["module"],
			message: "type: module 时必须配置 module"
		});
		else if (!isLocalModulePath(source.module)) ctx.addIssue({
			code: zod.z.ZodIssueCode.custom,
			path: ["module"],
			message: "module 必须是本地文件路径，不能是远程地址"
		});
		if (!source.export) ctx.addIssue({
			code: zod.z.ZodIssueCode.custom,
			path: ["export"],
			message: "type: module 时必须配置 export"
		});
	}
});
const IncrementalSchema = zod.z.object({
	/** 输入目录；省略时按 source 推导为 outputs/{source}/nodp */
	inputDir: zod.z.string().min(1).optional(),
	/** 缓存目录；省略时按 source 推导为 outputs/{source}/incremental */
	storeDir: zod.z.string().min(1).optional(),
	/** 导出目录；省略时为 <storeDir>/available */
	outputDir: zod.z.string().min(1).optional(),
	scheduler: zod.z.object({
		sampleRatio: zod.z.number().min(0).max(1).default(.08),
		fullRunEveryHours: zod.z.number().positive().default(24),
		goneAfterDays: zod.z.number().positive().default(7),
		resultTtlHours: zod.z.number().positive().default(12)
	}).default({}),
	l0: zod.z.object({
		enabled: zod.z.boolean().default(true),
		concurrency: zod.z.number().int().positive().default(100)
	}).default({}),
	l1: zod.z.object({
		/** off：全部直接进 L2；advisory：L1 只提供顺序提示；strict：L1 失败直接淘汰。 */
		mode: zod.z.enum([
			"off",
			"advisory",
			"strict"
		]).default("advisory"),
		concurrency: zod.z.number().int().positive().default(800),
		timeoutMs: zod.z.number().int().positive().default(1500)
	}).default({}),
	l2: zod.z.object({
		enabled: zod.z.boolean().default(true),
		url: zod.z.string().url().default("http://www.gstatic.com/generate_204"),
		timeoutMs: zod.z.number().int().positive().default(5e3),
		concurrency: zod.z.number().int().positive().default(200),
		instances: zod.z.number().int().positive().default(2),
		batchSize: zod.z.number().int().positive().default(800),
		/** 优先使用 /group/{name}/delay；失败时自动回退逐节点延迟测试。 */
		groupDelay: zod.z.boolean().default(true),
		groupDelayTimeoutMs: zod.z.number().int().positive().default(12e4),
		/** group delay 未返回结果的节点，用逐节点 /proxies/{name}/delay 确认。 */
		groupDelayFallback: zod.z.boolean().default(true),
		unifiedDelay: zod.z.boolean().default(true),
		logLevel: zod.z.enum([
			"silent",
			"error",
			"warning",
			"info",
			"debug"
		]).default("silent"),
		dns: IncrementalDnsSchema.optional()
	}).default({}),
	guard: zod.z.object({
		canaryCount: zod.z.number().int().nonnegative().default(15),
		canaryFailThreshold: zod.z.number().min(0).max(1).default(.5),
		driftFailureThreshold: zod.z.number().min(0).max(1).default(.2),
		/** 0 表示关闭 HOT 节点二次确认 */
		retryTimeoutMs: zod.z.number().int().nonnegative().default(5e3)
	}).default({}),
	scoring: zod.z.object({ 
	/** L2 默认 latency；balanced 保留原公式；speed 预留给 L3。 */
profile: zod.z.enum([
		"latency",
		"balanced",
		"speed"
	]).default("latency") }).default({})
}).default({});
const ConfigSchema = zod.z.object({
	githubProxyConfig: zod.z.string().default("./githubProxy.yaml"),
	downloadDir: zod.z.string().default("./downloads"),
	outputDir: zod.z.string().default("./outputs"),
	/** provider 下载文件的复用时间（毫秒）；0 表示每次都重新下载 */
	downloadUpdateInterval: zod.z.number().int().nonnegative().default(0),
	/** Stage 3 节点测速结果复用时间（毫秒）；0 表示每次都重新测速 */
	updateInterval: zod.z.number().int().nonnegative().default(0),
	providers: ProviderListSchema,
	/** CFW 来源配置；custom / flClashNode / jiedian 等 */
	sources: zod.z.record(SourceSchema).default({}),
	/** 增量测速库配置（L0-L2） */
	incremental: IncrementalSchema,
	group: zod.z.object({
		by: zod.z.enum([
			"provider",
			"region",
			"type"
		]).default("provider"),
		regionRules: zod.z.record(zod.z.string()).optional()
	}).default({}),
	test: zod.z.object({
		engine: zod.z.enum(["mihomo", "tcp"]).default("mihomo"),
		mihomoPath: zod.z.string().default("mihomo"),
		/** 按平台优先尝试的内核路径；都不可用时再回退 mihomoPath / PATH */
		mihomoPaths: MihomoPathsSchema,
		url: zod.z.string().url().default("https://www.gstatic.com/generate_204"),
		timeout: zod.z.number().int().positive().default(5e3),
		concurrency: zod.z.number().int().positive().default(50),
		/** 是否用 _nodp.yaml 内容 fingerprint 作为测速缓存有效性依据 */
		cacheFingerprint: zod.z.boolean().default(true)
	}).default({})
}).superRefine((cfg, ctx) => {
	for (const [sourceId, source] of Object.entries(cfg.sources)) {
		if (sourceId === "." || sourceId === ".." || !/^[A-Za-z0-9._-]+$/.test(sourceId)) ctx.addIssue({
			code: zod.z.ZodIssueCode.custom,
			path: ["sources", sourceId],
			message: `source id 只能包含字母、数字、点、下划线、短横线: ${sourceId}`
		});
		if (source.type === "config" && cfg.providers.length === 0) ctx.addIssue({
			code: zod.z.ZodIssueCode.custom,
			path: ["sources", sourceId],
			message: "type: config 的 source 需要 config.yaml.providers 非空"
		});
	}
});
const sourceBase = {
	name: zod.z.string().min(1),
	api: zod.z.string().url()
};
const JsonSourceSchema = zod.z.object({
	...sourceBase,
	type: zod.z.literal("json"),
	/** 响应 JSON 里数组的路径，如 `mirrors`、`data.list`；空串表示根就是数组 */
	path: zod.z.string().default(""),
	urlField: zod.z.string().min(1),
	statusField: zod.z.string().optional(),
	/** statusField 的值落在这个集合里才算成功（大小写不敏感，按字符串比较） */
	okValues: zod.z.array(zod.z.union([
		zod.z.string(),
		zod.z.number(),
		zod.z.boolean()
	])).default(["ok", "success"]),
	latencyField: zod.z.string().default("latency")
});
const TsArraySourceSchema = zod.z.object({
	...sourceBase,
	type: zod.z.literal("ts-array"),
	export: zod.z.string().min(1),
	urlField: zod.z.string().default("value")
});
const GithubProxyConfigSchema = zod.z.object({
	skipApiFailed: zod.z.boolean().default(true),
	/** JSON/ts 源结果缓存时间（毫秒）；0 表示不缓存 */
	updateInterval: zod.z.number().int().nonnegative().default(0),
	/** 缓存文件，相对 githubProxy.yaml 所在目录 */
	cacheFile: zod.z.string().min(1).default("./githubProxy.cache.json"),
	proxies: zod.z.array(zod.z.string().min(1)).default([]),
	latencyTest: zod.z.object({
		target: zod.z.string().url().default(DEFAULT_LATENCY_TARGET),
		/** 响应体必须包含的字符串，用来识别「200 但内容被改写」的代理；空串表示不检查 */
		expect: zod.z.string().default(DEFAULT_LATENCY_EXPECT),
		timeout: zod.z.number().int().positive().default(5e3),
		concurrency: zod.z.number().int().positive().default(20)
	}).default({}),
	providers: zod.z.array(zod.z.discriminatedUnion("type", [JsonSourceSchema, TsArraySourceSchema])).min(1)
});
// src/config/load.ts
function formatZodError(e, file) {
	return `配置文件校验失败 ${file}\n${e.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")}`;
}
async function readYaml(file) {
	let text;
	try {
		text = await (0, node_fs_promises.readFile)(file, "utf8");
	} catch (e) {
		throw new Error(`无法读取配置文件 ${file}: ${e.message}`);
	}
	return (0, js_yaml.load)(text, { json: true });
}
function parseWith(schema, raw, file) {
	try {
		return schema.parse(raw);
	} catch (e) {
		if (e instanceof zod.ZodError) throw new Error(formatZodError(e, file));
		throw e;
	}
}
/**
* 读取 config.yaml。其中的相对路径按「配置文件所在目录」解析，返回的路径均为绝对路径。
*/
async function loadConfig(configPath) {
	const abs = node_path.default.resolve(configPath);
	const config = parseWith(ConfigSchema, await readYaml(abs), abs);
	const base = node_path.default.dirname(abs);
	const resolveMihomoPath = (value) => /[\\/]/.test(value) ? node_path.default.resolve(base, value) : value;
	const mihomoPath = resolveMihomoPath(config.test.mihomoPath);
	const mihomoPaths = {
		windows: config.test.mihomoPaths.windows.map(resolveMihomoPath),
		linux: config.test.mihomoPaths.linux.map(resolveMihomoPath)
	};
	const resolveOptionalPath = (value) => value ? node_path.default.resolve(base, value) : void 0;
	const incrementalInputDir = resolveOptionalPath(config.incremental.inputDir);
	const incrementalStoreDir = resolveOptionalPath(config.incremental.storeDir);
	const incrementalOutputDir = resolveOptionalPath(config.incremental.outputDir);
	return {
		...config,
		githubProxyConfig: node_path.default.resolve(base, config.githubProxyConfig),
		downloadDir: node_path.default.resolve(base, config.downloadDir),
		outputDir: node_path.default.resolve(base, config.outputDir),
		sources: Object.fromEntries(Object.entries(config.sources).map(([id, source]) => [id, {
			...source,
			...source.providersFile ? { providersFile: node_path.default.resolve(base, source.providersFile) } : {},
			...source.mainConfig ? { mainConfig: node_path.default.resolve(base, source.mainConfig) } : {},
			...source.module ? { module: node_path.default.resolve(base, source.module) } : {}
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
	const abs = node_path.default.resolve(file);
	const config = parseWith(GithubProxyConfigSchema, await readYaml(abs), abs);
	return {
		...config,
		cacheFile: node_path.default.resolve(node_path.default.dirname(abs), config.cacheFile)
	};
}
Object.defineProperty(exports, "ProviderListSchema", {
	enumerable: true,
	get: function() {
		return ProviderListSchema;
	}
});
Object.defineProperty(exports, "__exportAll", {
	enumerable: true,
	get: function() {
		return __exportAll;
	}
});
Object.defineProperty(exports, "__toESM", {
	enumerable: true,
	get: function() {
		return __toESM;
	}
});
Object.defineProperty(exports, "loadConfig", {
	enumerable: true,
	get: function() {
		return loadConfig;
	}
});
Object.defineProperty(exports, "loadGithubProxyConfig", {
	enumerable: true,
	get: function() {
		return loadGithubProxyConfig;
	}
});
