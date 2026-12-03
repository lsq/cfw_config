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
const require_logger = require("./logger.js");
const require_fetch = require("./fetch.js");
const require_single_flight = require("./single-flight.js");
let json5 = require("json5");
const require_github = require("./github.js");
let node_crypto = require("node:crypto");
const require_pool = require("./pool.js");
node_path = __toESM(node_path, 1);
json5 = __toESM(json5, 1);
// src/config/schema.ts
/** 默认测速目标：GitHub 官方 gitignore 仓库里一个稳定的小文件（内容含 node_modules）。 */
const DEFAULT_LATENCY_TARGET = "https://raw.githubusercontent.com/github/gitignore/main/Node.gitignore";
const DEFAULT_LATENCY_EXPECT = "node_modules";
const urlList = zod.z.union([zod.z.string().url(), zod.z.array(zod.z.string().url()).min(1)]).transform((v) => Array.isArray(v) ? v : [v]);
const MihomoPathsSchema = zod.z.object({
	windows: zod.z.array(zod.z.string().min(1)).default([]),
	linux: zod.z.array(zod.z.string().min(1)).default([])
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
const SourceSchema = zod.z.object({
	type: zod.z.enum([
		"config",
		"flclash",
		"file"
	]),
	useTested: zod.z.boolean().default(false),
	testBeforeGenerate: zod.z.boolean().default(false),
	method: zod.z.union([zod.z.literal(1), zod.z.literal(2)]).optional(),
	templateset: zod.z.union([zod.z.string().min(1), zod.z.number().int().positive()]).optional(),
	mainConfig: zod.z.string().min(1).optional(),
	providersFile: zod.z.string().min(1).optional()
}).superRefine((source, ctx) => {
	if (source.type === "file" && !source.providersFile) ctx.addIssue({
		code: zod.z.ZodIssueCode.custom,
		path: ["providersFile"],
		message: "type: file 时必须配置 providersFile"
	});
});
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
	return {
		...config,
		githubProxyConfig: node_path.default.resolve(base, config.githubProxyConfig),
		downloadDir: node_path.default.resolve(base, config.downloadDir),
		outputDir: node_path.default.resolve(base, config.outputDir),
		sources: Object.fromEntries(Object.entries(config.sources).map(([id, source]) => [id, {
			...source,
			...source.providersFile ? { providersFile: node_path.default.resolve(base, source.providersFile) } : {},
			...source.mainConfig ? { mainConfig: node_path.default.resolve(base, source.mainConfig) } : {}
		}])),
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
// src/middleware/github-proxy/adapters/json.ts
function isRecord$1(v) {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}
/** 按 `a.b.0.c` 形式取值 */
function getByPath(obj, pathStr) {
	if (!pathStr) return obj;
	let cur = obj;
	for (const key of pathStr.split(".")) if (Array.isArray(cur)) cur = cur[Number(key)];
	else if (isRecord$1(cur)) cur = cur[key];
	else return void 0;
	return cur;
}
function parseJsonSource(src, data) {
	const arr = getByPath(data, src.path);
	if (!Array.isArray(arr)) throw new Error(`${src.name}: path "${src.path}" 取到的不是数组`);
	const okSet = new Set(src.okValues.map((v) => String(v).toLowerCase()));
	const out = [];
	for (const item of arr) {
		const url = typeof item === "string" ? item : isRecord$1(item) ? item[src.urlField] : void 0;
		if (typeof url !== "string" || !url.trim()) continue;
		const cand = {
			url,
			source: src.name
		};
		if (isRecord$1(item)) {
			if (src.statusField && item[src.statusField] !== void 0) cand.apiStatus = okSet.has(String(item[src.statusField]).toLowerCase()) ? "ok" : "failed";
			const lat = item[src.latencyField];
			if (typeof lat === "number" && Number.isFinite(lat)) cand.apiLatency = lat;
		}
		out.push(cand);
	}
	return out;
}
async function fetchJsonSource(src, opts = {}) {
	let res;
	try {
		res = await require_fetch.fetchText(src.api, {
			timeout: opts.timeout ?? 15e3,
			fetchImpl: opts.fetchImpl
		});
	} catch (e) {
		throw new Error(`${src.name}: 请求失败 ${require_fetch.describeError(e)}`);
	}
	if (!res.ok) throw new Error(`${src.name}: HTTP ${res.status}`);
	let data;
	try {
		data = JSON.parse(res.text);
	} catch {
		throw new Error(`${src.name}: 响应不是合法 JSON`);
	}
	return parseJsonSource(src, data);
}
// src/middleware/github-proxy/adapters/ts-array.ts
function escapeRegExp(s) {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function decodeTemplateString(raw) {
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch !== "\\") {
			if (ch === "\r") {
				out += "\n";
				if (raw[i + 1] === "\n") i++;
			} else out += ch;
			continue;
		}
		const next = raw[++i];
		if (next === void 0) throw new Error("模板字符串以未完成的转义结尾");
		switch (next) {
			case "n":
				out += "\n";
				break;
			case "r":
				out += "\r";
				break;
			case "t":
				out += "	";
				break;
			case "b":
				out += "\b";
				break;
			case "f":
				out += "\f";
				break;
			case "v":
				out += "\v";
				break;
			case "0":
				out += "\0";
				break;
			case "\r":
				if (raw[i + 1] === "\n") i++;
				break;
			case "\n": break;
			case "x": {
				const hex = raw.slice(i + 1, i + 3);
				if (!/^[0-9a-f]{2}$/i.test(hex)) throw new Error("模板字符串包含非法的 \\x 转义");
				out += String.fromCharCode(Number.parseInt(hex, 16));
				i += 2;
				break;
			}
			case "u":
				if (raw[i + 1] === "{") {
					const end = raw.indexOf("}", i + 2);
					if (end === -1) throw new Error("模板字符串包含未闭合的 \\u{...} 转义");
					const hex = raw.slice(i + 2, end);
					if (!/^[0-9a-f]+$/i.test(hex)) throw new Error("模板字符串包含非法的 \\u{...} 转义");
					const codePoint = Number.parseInt(hex, 16);
					if (codePoint > 1114111) throw new Error("模板字符串包含超出范围的 \\u{...} 转义");
					out += String.fromCodePoint(codePoint);
					i = end;
				} else {
					const hex = raw.slice(i + 1, i + 5);
					if (!/^[0-9a-f]{4}$/i.test(hex)) throw new Error("模板字符串包含非法的 \\u 转义");
					out += String.fromCharCode(Number.parseInt(hex, 16));
					i += 4;
				}
				break;
			default: out += next;
		}
	}
	return out;
}
function normalizeTemplateLiterals(literal) {
	let out = "";
	for (let i = 0; i < literal.length; i++) {
		const ch = literal[i];
		const next = literal[i + 1];
		if (ch === "/" && next === "/") {
			const end = literal.indexOf("\n", i);
			if (end === -1) {
				out += literal.slice(i);
				break;
			}
			out += literal.slice(i, end + 1);
			i = end;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = literal.indexOf("*/", i + 2);
			if (end === -1) throw new Error("数组字面量中的注释没有闭合");
			out += literal.slice(i, end + 2);
			i = end + 1;
			continue;
		}
		if (ch === "\"" || ch === "'") {
			let end = i + 1;
			for (; end < literal.length; end++) if (literal[end] === "\\") end++;
			else if (literal[end] === ch) break;
			if (end >= literal.length) throw new Error("数组字面量中的字符串没有闭合");
			out += literal.slice(i, end + 1);
			i = end;
			continue;
		}
		if (ch === "`") {
			let end = i + 1;
			let closed = false;
			for (; end < literal.length; end++) {
				const c = literal[end];
				if (c === "\\") {
					end++;
					continue;
				}
				if (c === "`") {
					closed = true;
					break;
				}
				if (c === "$" && literal[end + 1] === "{") throw new Error("数组字面量包含带 ${} 插值的模板字符串，无法静态解析");
			}
			if (!closed) throw new Error("数组字面量中的模板字符串没有闭合");
			out += JSON.stringify(decodeTemplateString(literal.slice(i + 1, end)));
			i = end;
			continue;
		}
		out += ch;
	}
	return out;
}
/**
* 从 TS 源码里截出 `export const NAME ... = [ ... ]` 的数组字面量文本。
* 不执行任何代码：按字符扫描，识别字符串/模板串/注释，做方括号配对。
*/
function extractExportedArray(source, exportName) {
	const m = new RegExp(`export\\s+(?:const|let|var)\\s+${escapeRegExp(exportName)}\\b[^=]*=\\s*`).exec(source);
	if (!m) throw new Error(`找不到 export ${exportName}`);
	const start = m.index + m[0].length;
	if (source[start] !== "[") throw new Error(`export ${exportName} 的值不是数组字面量`);
	let depth = 0;
	for (let i = start; i < source.length; i++) {
		const ch = source[i];
		const next = source[i + 1];
		if (ch === "/" && next === "/") {
			const nl = source.indexOf("\n", i);
			if (nl === -1) break;
			i = nl;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = source.indexOf("*/", i + 2);
			if (end === -1) break;
			i = end + 1;
			continue;
		}
		if (ch === "\"" || ch === "'" || ch === "`") {
			for (i++; i < source.length; i++) if (source[i] === "\\") i++;
			else if (source[i] === ch) break;
			continue;
		}
		if (ch === "[") depth++;
		else if (ch === "]") {
			depth--;
			if (depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error(`export ${exportName} 的方括号没有闭合`);
}
function parseTsArraySource(src, text) {
	const literal = extractExportedArray(text, src.export);
	let normalized;
	try {
		normalized = normalizeTemplateLiterals(literal);
	} catch (e) {
		throw new Error(`${src.name}: ${e.message}`);
	}
	let arr;
	try {
		arr = json5.default.parse(normalized);
	} catch (e) {
		throw new Error(`${src.name}: 数组字面量无法解析（可能含变量或表达式）: ${e.message}`);
	}
	if (!Array.isArray(arr)) throw new Error(`${src.name}: 解析结果不是数组`);
	const out = [];
	for (const item of arr) {
		const v = typeof item === "string" ? item : item && typeof item === "object" ? item[src.urlField] : void 0;
		if (typeof v === "string" && v.trim()) out.push({
			url: v,
			source: src.name
		});
	}
	return out;
}
/**
* 下载并解析。blob 链接先转 raw，先直连；失败后依次用 fallbackProxies 重试（前缀拼接）。
*/
async function fetchTsArraySource(src, opts = {}) {
	const rawUrl = require_github.blobToRaw(src.api) ?? src.api;
	const attempts = [rawUrl, ...(opts.fallbackProxies ?? []).map((p) => `${p.replace(/\/+$/, "")}/${rawUrl}`)];
	const errors = [];
	for (const url of attempts) try {
		const res = await require_fetch.fetchText(url, {
			timeout: opts.timeout ?? 15e3,
			fetchImpl: opts.fetchImpl
		});
		if (res.ok && res.text.includes(src.export)) return parseTsArraySource(src, res.text);
		errors.push(`${url} → HTTP ${res.status}${res.ok ? "（内容不含目标导出）" : ""}`);
	} catch (e) {
		errors.push(`${url} → ${require_fetch.describeError(e)}`);
	}
	throw new Error(`${src.name}: 获取失败\n    ${errors.join("\n    ")}`);
}
// src/middleware/github-proxy/cache.ts
const CACHE_VERSION = 1;
const DEFAULT_LOCK_TIMEOUT_MS = 5e3;
const DEFAULT_STALE_LOCK_MS = 1e4;
const DEFAULT_LOCK_RETRY_MS = 50;
let tmpSequence = 0;
function cacheKeyOf(source) {
	return JSON.stringify(source);
}
/** 测速结果只与候选 URL、来源、测速目标和预期内容有关。 */
function latencyKeyOf(candidates, opts) {
	const items = candidates.map((c) => ({
		url: c.url,
		sources: c.sources
	})).sort((a, b) => a.url.localeCompare(b.url));
	return JSON.stringify({
		target: opts.target,
		expect: opts.expect ?? "",
		timeout: opts.timeout,
		items
	});
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function toCandidate(value) {
	if (!isRecord(value)) return null;
	const { url, source, apiStatus, apiLatency } = value;
	if (typeof url !== "string" || !url.trim() || typeof source !== "string" || !source.trim()) return null;
	const candidate = {
		url,
		source
	};
	if (apiStatus === "ok" || apiStatus === "failed") candidate.apiStatus = apiStatus;
	if (typeof apiLatency === "number" && Number.isFinite(apiLatency)) candidate.apiLatency = apiLatency;
	return candidate;
}
function toRankedProxy(value) {
	if (!isRecord(value)) return null;
	const { url, latency, source, sources } = value;
	if (typeof url !== "string" || !url.trim() || typeof latency !== "number" || !Number.isFinite(latency)) return null;
	const firstSource = typeof source === "string" ? source : "";
	return {
		url,
		latency,
		source: firstSource,
		sources: Array.isArray(sources) ? sources.filter((s) => typeof s === "string") : firstSource ? [firstSource] : []
	};
}
function parseEntry(value) {
	if (!isRecord(value) || typeof value.at !== "number" || !Number.isFinite(value.at) || !Array.isArray(value.items)) return null;
	const items = value.items.map(toCandidate).filter((item) => item !== null);
	return {
		at: value.at,
		items
	};
}
function parseLatencyEntry(value) {
	if (!isRecord(value) || typeof value.at !== "number" || !Number.isFinite(value.at) || !Array.isArray(value.proxies)) return null;
	const proxies = value.proxies.map(toRankedProxy).filter((item) => item !== null);
	return {
		at: value.at,
		proxies
	};
}
async function readCacheFile(file) {
	const data = {
		entries: /* @__PURE__ */ new Map(),
		latency: /* @__PURE__ */ new Map()
	};
	let raw;
	try {
		raw = await (0, node_fs_promises.readFile)(file, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return data;
		throw error;
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error(`缓存文件不是合法 JSON: ${file}`);
	}
	if (!isRecord(parsed) || parsed.version !== CACHE_VERSION || !isRecord(parsed.entries)) throw new Error(`缓存文件格式不受支持: ${file}`);
	for (const [key, value] of Object.entries(parsed.entries)) {
		const entry = parseEntry(value);
		if (entry) data.entries.set(key, entry);
	}
	if (parsed.latency !== void 0) {
		if (!isRecord(parsed.latency)) throw new Error(`缓存文件格式不受支持: ${file}`);
		for (const [key, value] of Object.entries(parsed.latency)) {
			const entry = parseLatencyEntry(value);
			if (entry) data.latency.set(key, entry);
		}
	}
	return data;
}
async function writeCacheFile(file, entries, latency) {
	const payload = {
		version: CACHE_VERSION,
		entries: Object.fromEntries(entries),
		latency: Object.fromEntries(latency)
	};
	const text = `${JSON.stringify(payload, null, 2)}\n`;
	await (0, node_fs_promises.mkdir)(node_path.default.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${++tmpSequence}.tmp`;
	await (0, node_fs_promises.writeFile)(tmp, text, "utf8");
	try {
		await (0, node_fs_promises.rename)(tmp, file);
	} catch {
		await (0, node_fs_promises.rm)(tmp, { force: true }).catch(() => void 0);
		await (0, node_fs_promises.writeFile)(file, text, "utf8");
	}
}
function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
async function acquireCacheLock(file, options = {}) {
	const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
	const staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
	const lockRetryMs = options.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS;
	const lockFile = `${file}.lock`;
	const token = `${process.pid}-${Date.now()}-${(0, node_crypto.randomBytes)(6).toString("hex")}`;
	const deadline = Date.now() + lockTimeoutMs;
	await (0, node_fs_promises.mkdir)(node_path.default.dirname(lockFile), { recursive: true });
	for (;;) try {
		const handle = await (0, node_fs_promises.open)(lockFile, "wx");
		try {
			const info = {
				token,
				pid: process.pid,
				at: Date.now()
			};
			await handle.writeFile(JSON.stringify(info), "utf8");
		} finally {
			await handle.close();
		}
		return async () => {
			try {
				const raw = await (0, node_fs_promises.readFile)(lockFile, "utf8");
				if (JSON.parse(raw).token !== token) return;
				await (0, node_fs_promises.rm)(lockFile, { force: true });
			} catch (error) {
				if (error.code !== "ENOENT") throw error;
			}
		};
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
		try {
			const info = await (0, node_fs_promises.stat)(lockFile);
			if (Date.now() - info.mtimeMs >= staleLockMs) {
				await (0, node_fs_promises.rm)(lockFile, { force: true });
				continue;
			}
		} catch (statError) {
			if (statError.code === "ENOENT") continue;
			throw statError;
		}
		if (Date.now() >= deadline) throw new Error(`获取缓存锁超时: ${lockFile}`);
		await sleep(lockRetryMs);
	}
}
var GithubProxyCache = class {
	file;
	options;
	entries = /* @__PURE__ */ new Map();
	latency = /* @__PURE__ */ new Map();
	loaded = false;
	dirty = false;
	mutation = 0;
	constructor(file, options = {}) {
		this.file = file;
		this.options = options;
	}
	async load() {
		if (this.loaded) return;
		this.loaded = true;
		const data = await readCacheFile(this.file);
		for (const [key, entry] of data.entries) this.entries.set(key, entry);
		for (const [key, entry] of data.latency) this.latency.set(key, entry);
	}
	get(key, now, interval) {
		if (interval <= 0) return null;
		const entry = this.entries.get(key);
		if (!entry) return null;
		const ageMs = now - entry.at;
		if (ageMs < 0 || ageMs >= interval) return null;
		return {
			items: entry.items,
			ageMs
		};
	}
	getLatency(key, now, interval) {
		if (interval <= 0) return null;
		const entry = this.latency.get(key);
		if (!entry) return null;
		const ageMs = now - entry.at;
		if (ageMs < 0 || ageMs >= interval) return null;
		return {
			proxies: entry.proxies,
			ageMs
		};
	}
	set(key, items, now) {
		this.entries.set(key, {
			at: now,
			items
		});
		this.markDirty();
	}
	setLatency(key, proxies, now) {
		this.latency.set(key, {
			at: now,
			proxies
		});
		this.markDirty();
	}
	markDirty() {
		this.dirty = true;
		this.mutation += 1;
	}
	async flush() {
		if (!this.dirty) return;
		const mutation = this.mutation;
		const release = await acquireCacheLock(this.file, this.options);
		try {
			const onDisk = await readCacheFile(this.file);
			for (const [key, entry] of onDisk.entries) {
				const current = this.entries.get(key);
				if (!current || entry.at > current.at) this.entries.set(key, entry);
			}
			for (const [key, entry] of onDisk.latency) {
				const current = this.latency.get(key);
				if (!current || entry.at > current.at) this.latency.set(key, entry);
			}
			await writeCacheFile(this.file, this.entries, this.latency);
		} finally {
			await release();
		}
		if (this.mutation === mutation) this.dirty = false;
	}
};
// src/middleware/github-proxy/latency.ts
/** 给 target 追加缓存刷新参数，已有 t 覆盖，其他 query/hash 保留。 */
function withTimeParam(target, time) {
	try {
		const url = new URL(target);
		url.searchParams.set("t", String(time));
		return url.toString();
	} catch {
		return `${target}${target.includes("?") ? "&" : "?"}t=${encodeURIComponent(String(time))}`;
	}
}
/** 通过代理请求 target，要求 200 且内容符合预期。 */
async function measureProxy(proxyUrl, opts) {
	try {
		const target = withTimeParam(opts.target, opts.time ?? Date.now());
		const res = await require_fetch.fetchText(require_github.applyProxy(proxyUrl, target), {
			timeout: opts.timeout,
			fetchImpl: opts.fetchImpl
		});
		if (res.status !== 200) return {
			ok: false,
			error: `HTTP ${res.status}`
		};
		if (opts.expect && !res.text.includes(opts.expect)) return {
			ok: false,
			error: "内容不符合预期"
		};
		return {
			ok: true,
			ms: res.ms
		};
	} catch (e) {
		return {
			ok: false,
			error: require_fetch.describeError(e)
		};
	}
}
/** 本机实测，剔除失败项，按延迟升序（同延迟按 URL 排序保证稳定）。 */
async function rankByLatency(candidates, opts) {
	const time = opts.time ?? Date.now();
	const results = await require_pool.pool(candidates, opts.concurrency, async (c) => ({
		c,
		r: await measureProxy(c.url, {
			...opts,
			time
		})
	}));
	const ranked = [];
	for (const { c, r } of results) {
		if (!r.ok) continue;
		ranked.push({
			url: c.url,
			latency: r.ms,
			source: c.sources[0] ?? "",
			sources: c.sources
		});
	}
	return ranked.sort((a, b) => a.latency - b.latency || a.url.localeCompare(b.url));
}
// src/middleware/github-proxy/normalize.ts
/** 补 https://、去末尾 /、去 query/hash、域名小写。非法或非 http(s) 返回 null。 */
function normalizeProxyUrl(raw) {
	let s = raw.trim();
	if (!s) return null;
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
	let u;
	try {
		u = new URL(s);
	} catch {
		return null;
	}
	if (u.protocol !== "https:" && u.protocol !== "http:") return null;
	const pathname = u.pathname.replace(/\/+$/, "");
	return `${u.protocol}//${u.host.toLowerCase()}${pathname}`;
}
/**
* 规范化并按 URL 合并。
* - sources：保留所有提供该 URL 的来源
* - apiStatus：任一来源说 ok 则 ok；否则任一说 failed 则 failed；都没有则 undefined
* - apiLatency：取最小值
*/
function mergeCandidates(candidates) {
	const map = /* @__PURE__ */ new Map();
	for (const c of candidates) {
		const url = normalizeProxyUrl(c.url);
		if (!url) continue;
		let m = map.get(url);
		if (!m) {
			m = {
				url,
				sources: []
			};
			map.set(url, m);
		}
		if (!m.sources.includes(c.source)) m.sources.push(c.source);
		if (c.apiStatus === "ok") m.apiStatus = "ok";
		else if (c.apiStatus === "failed" && m.apiStatus !== "ok") m.apiStatus = "failed";
		if (typeof c.apiLatency === "number" && Number.isFinite(c.apiLatency)) m.apiLatency = m.apiLatency === void 0 ? c.apiLatency : Math.min(m.apiLatency, c.apiLatency);
	}
	return [...map.values()];
}
// src/middleware/github-proxy/index.ts
/**
* 取得按本机延迟升序排列的 GitHub 代理前缀列表。
* 1. 并发请求 json 源；2. 取 ts-array 源（直连失败则用前面得到的代理重试）；
* 3. 规范化合并去重；4. 按 skipApiFailed 预过滤；5. 本机实测排序。
*/
async function getRankedGithubProxies(configPath, options = {}) {
	const cfg = await loadGithubProxyConfig(configPath);
	const skipApiFailed = options.skipApiFailed ?? cfg.skipApiFailed;
	const { fetchImpl } = options;
	const now = options.now ?? Date.now;
	const flightFetchId = require_fetch.getFetchImplId(fetchImpl ?? fetch);
	const jsonSources = cfg.providers.filter((p) => p.type === "json");
	const tsSources = cfg.providers.filter((p) => p.type === "ts-array");
	const cache = cfg.updateInterval > 0 ? new GithubProxyCache(cfg.cacheFile, options.cacheOptions) : null;
	if (cache) try {
		await cache.load();
	} catch (e) {
		require_logger.logger.warn(`[github-proxy] 读取缓存失败，忽略: ${require_fetch.describeError(e)}`);
	}
	const cacheHit = (src) => cache ? cache.get(cacheKeyOf(src), now(), cfg.updateInterval) : null;
	const cacheStore = (src, items) => {
		cache?.set(cacheKeyOf(src), items, now());
	};
	const cacheLabel = (hit) => `缓存，${Math.round(hit.ageMs / 1e3)}s 前`;
	const flushCache = async () => {
		if (!cache) return;
		try {
			await cache.flush();
		} catch (e) {
			require_logger.logger.warn(`[github-proxy] 写入缓存失败: ${require_fetch.describeError(e)}`);
		}
	};
	const collected = cfg.proxies.map((url) => ({
		url,
		source: "config",
		apiStatus: "ok"
	}));
	if (collected.length > 0) require_logger.logger.info(`[github-proxy] config: ${collected.length} 个候选`);
	try {
		(await Promise.allSettled(jsonSources.map(async (s) => {
			const hit = cacheHit(s);
			if (hit) return {
				items: hit.items,
				hit
			};
			const items = await fetchJsonSource(s, { fetchImpl });
			cacheStore(s, items);
			return {
				items,
				hit: null
			};
		}))).forEach((r, i) => {
			const name = jsonSources[i].name;
			if (r.status === "fulfilled") {
				const suffix = r.value.hit ? `（${cacheLabel(r.value.hit)}）` : "";
				require_logger.logger.info(`[github-proxy] ${name}: ${r.value.items.length} 个候选${suffix}`);
				collected.push(...r.value.items);
			} else require_logger.logger.warn(`[github-proxy] ${r.reason.message}`);
		});
		for (const src of tsSources) {
			const hit = cacheHit(src);
			if (hit) {
				require_logger.logger.info(`[github-proxy] ${src.name}: ${hit.items.length} 个候选（${cacheLabel(hit)}）`);
				collected.push(...hit.items);
				continue;
			}
			try {
				const items = await fetchTsArraySource(src, {
					fetchImpl,
					fallbackProxies: mergeCandidates(collected).filter((c) => c.apiStatus !== "failed").sort((a, b) => (a.apiLatency ?? 1e400) - (b.apiLatency ?? 1e400)).slice(0, 5).map((c) => c.url)
				});
				cacheStore(src, items);
				require_logger.logger.info(`[github-proxy] ${src.name}: ${items.length} 个候选`);
				collected.push(...items);
			} catch (e) {
				require_logger.logger.warn(`[github-proxy] ${require_fetch.describeError(e)}`);
			}
		}
		const merged = mergeCandidates(collected);
		const candidates = skipApiFailed ? merged.filter((c) => c.apiStatus !== "failed") : merged;
		require_logger.logger.info(`[github-proxy] 合并去重后 ${merged.length} 个，${skipApiFailed ? `跳过 API 标记失败的后剩 ${candidates.length} 个，` : ""}开始本机测速`);
		if (candidates.length === 0) return [];
		const latencyKey = latencyKeyOf(candidates, cfg.latencyTest);
		const latencyLabel = (hit) => `缓存，${Math.round(hit.ageMs / 1e3)}s 前`;
		const cachedLatency = cache?.getLatency(latencyKey, now(), cfg.updateInterval) ?? null;
		if (cachedLatency) {
			require_logger.logger.info(`[github-proxy] 测速${latencyLabel(cachedLatency)}；可用 ${cachedLatency.proxies.length}/${candidates.length}`);
			return cachedLatency.proxies;
		}
		return await require_single_flight.singleFlight(`github-proxy-latency:${flightFetchId}:${latencyKey}`, async () => {
			const fresh = cache?.getLatency(latencyKey, now(), cfg.updateInterval);
			if (fresh) {
				require_logger.logger.info(`[github-proxy] 测速${latencyLabel(fresh)}；可用 ${fresh.proxies.length}/${candidates.length}`);
				return fresh.proxies;
			}
			const measured = await rankByLatency(candidates, {
				...cfg.latencyTest,
				fetchImpl
			});
			cache?.setLatency(latencyKey, measured, now());
			require_logger.logger.info(`[github-proxy] 可用 ${measured.length}/${candidates.length}`);
			return measured;
		});
	} finally {
		await flushCache();
	}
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
Object.defineProperty(exports, "getRankedGithubProxies", {
	enumerable: true,
	get: function() {
		return getRankedGithubProxies;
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
