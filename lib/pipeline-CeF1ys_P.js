const require_github_proxy = require("./github-proxy-DjyCQhGd.js");
let node_fs_promises = require("node:fs/promises");
let node_path = require("node:path");
const require_github = require("./github.js");
let js_yaml = require("js-yaml");
const require_logger = require("./logger.js");
const require_converter = require("./converter.js");
const require_fetch = require("./fetch.js");
const require_pool = require("./pool.js");
const require_fetchFlclashnode = require("./fetchFlclashnode.js");
let node_crypto = require("node:crypto");
const require_single_flight = require("./single-flight.js");
let node_child_process = require("node:child_process");
let node_net = require("node:net");
let node_os = require("node:os");
node_path = require_github_proxy.__toESM(node_path, 1);
node_net = require_github_proxy.__toESM(node_net, 1);
// src/downloader/filename.ts
function sanitizeFileName(s) {
	return s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_");
}
/** URL 路径最后一段（取自还原后的原始 URL，去掉 query/hash）；以 `/` 结尾或没有路径则返回 null。 */
function remoteFileName(url) {
	const restored = require_github.resolveSource(url).url;
	let u;
	try {
		u = new URL(restored);
	} catch {
		return null;
	}
	if (u.pathname.endsWith("/")) return null;
	const last = u.pathname.split("/").filter(Boolean).pop();
	if (!last) return null;
	let decoded = last;
	try {
		decoded = decodeURIComponent(last);
	} catch {}
	return sanitizeFileName(decoded).trim() || null;
}
/** `a.yaml` + 1 → `a.1.yaml`；无扩展名 → `a.1` */
function withSuffix(file, n) {
	const idx = file.lastIndexOf(".");
	return idx <= 0 ? `${file}.${n}` : `${file.slice(0, idx)}.${n}${file.slice(idx)}`;
}
/**
* 为所有 provider 的所有 url 生成确定的文件名：`{name}_{远程文件名}`。
* 纯函数、不依赖网络，下载阶段和去重阶段都用它，因此不需要靠文件名前缀去匹配文件。
* - 全局范围内重名（忽略大小写）追加序号：`fanpx_clash-meta.1.yaml`
* - 没有远程文件名：`{name}_{该 provider 内 url 序号，从 1 起}.txt`
*/
function planDownloads(providers) {
	const used = /* @__PURE__ */ new Set();
	const plan = [];
	for (const p of providers) p.url.forEach((url, i) => {
		const remote = remoteFileName(url);
		const base = sanitizeFileName(`${p.name}_${remote ?? `${i + 1}.txt`}`);
		let fileName = base;
		for (let n = 1; used.has(fileName.toLowerCase()); n++) fileName = withSuffix(base, n);
		used.add(fileName.toLowerCase());
		plan.push({
			provider: p.name,
			type: p.type,
			url,
			fileName
		});
	});
	return plan;
}
// src/grouper/index.ts
/** 内置地区规则，按顺序匹配，先中先得。拉丁缩写要求前后不是字母，避免误伤。 */
const BUILTIN_REGION_RULES = {
	HK: "香港|(?<![a-z])HK(?![a-z])|Hong ?Kong|🇭🇰",
	TW: "台湾|台灣|臺灣|(?<![a-z])TW(?![a-z])|Taiwan|🇹🇼",
	JP: "日本|东京|大阪|(?<![a-z])JP(?![a-z])|Japan|Tokyo|Osaka|🇯🇵",
	SG: "新加坡|狮城|(?<![a-z])SG(?![a-z])|Singapore|🇸🇬",
	US: "美国|美國|(?<![a-z])USA?(?![a-z])|United ?States|Los ?Angeles|San ?Jose|Seattle|🇺🇸",
	KR: "韩国|韓國|首尔|(?<![a-z])KR(?![a-z])|Korea|Seoul|🇰🇷",
	UK: "英国|英國|(?<![a-z])(?:UK|GB)(?![a-z])|United ?Kingdom|Britain|London|🇬🇧"
};
const OTHER_GROUP = "other";
function compileRegionRules(custom) {
	const merged = {
		...BUILTIN_REGION_RULES,
		...custom ?? {}
	};
	return Object.entries(merged).map(([key, pattern]) => {
		try {
			return [key, new RegExp(pattern, "iu")];
		} catch (e) {
			throw new Error(`regionRules.${key} 不是合法正则: ${e.message}`);
		}
	});
}
function regionOf(name, rules) {
	for (const [key, re] of rules) if (re.test(name)) return key;
	return OTHER_GROUP;
}
/** 分组；Map 的 key 顺序为首次出现顺序，组内顺序保持输入顺序。 */
function groupProxies(items, by, regionRules) {
	const rules = by === "region" ? compileRegionRules(regionRules) : [];
	const groups = /* @__PURE__ */ new Map();
	for (const { proxy, provider } of items) {
		const key = by === "provider" ? provider : by === "type" ? String(proxy.type).toLowerCase() : regionOf(proxy.name, rules);
		let list = groups.get(key);
		if (!list) groups.set(key, list = []);
		list.push(proxy);
	}
	return groups;
}
// src/parser/yaml.ts
function isProxyLike(v) {
	if (!v || typeof v !== "object") return false;
	const o = v;
	return typeof o.type === "string" && o.server != null && o.port != null;
}
function collectProxyList(doc) {
	if (Array.isArray(doc)) return doc;
	if (!doc || typeof doc !== "object") return [];
	const o = doc;
	const list = [];
	const append = (value) => {
		if (Array.isArray(value)) list.push(...value);
	};
	append(o.proxies);
	append(o.Proxy);
	append(o.payload);
	const providers = o["proxy-providers"];
	if (providers && typeof providers === "object" && !Array.isArray(providers)) {
		for (const provider of Object.values(providers)) if (Array.isArray(provider)) append(provider);
		else if (provider && typeof provider === "object") {
			const p = provider;
			append(p.proxies);
			append(p.payload);
		}
	}
	return list;
}
/** 看起来像 Clash YAML（顶层有 proxies:） */
function looksLikeClashYaml(text) {
	return /^\s*(?:proxies|Proxy|payload|proxy-providers)\s*:/m.test(text) || /^\s*-\s+(?:name|type)\s*:/m.test(text);
}
/**
* 解析 Clash YAML，取 `proxies`（兼容旧版 `Proxy`、proxy-provider 的 `payload`、根为数组）。
* 用 json:true 让重复 key 后者覆盖，而不是整个文件解析失败——订阅文件里常见。
*/
function parseClashYaml(text) {
	const list = collectProxyList((0, js_yaml.load)(text, { json: true }));
	if (list.length === 0) return [];
	return list.filter(isProxyLike).map((p) => {
		const proxy = { ...p };
		proxy.name = proxy.name != null ? String(proxy.name) : `${proxy.type}-${proxy.server}:${proxy.port}`;
		proxy.server = String(proxy.server);
		proxy.port = Number(proxy.port);
		return proxy;
	});
}
// src/output.ts
function toYaml(proxies) {
	return (0, js_yaml.dump)({ proxies }, {
		noRefs: true,
		lineWidth: -1
	});
}
async function writeProxyFile(file, proxies) {
	await (0, node_fs_promises.mkdir)(node_path.default.dirname(file), { recursive: true });
	await (0, node_fs_promises.writeFile)(file, toYaml(proxies), "utf8");
}
/** 列出目录下匹配后缀的文件名（排序）；目录不存在返回空数组。 */
async function listFiles(dir, suffix) {
	try {
		return (await (0, node_fs_promises.readdir)(dir)).filter((f) => f.endsWith(suffix)).sort();
	} catch {
		return [];
	}
}
/** 删除目录下匹配后缀的旧产物，避免切换分组方式后残留过期文件。 */
async function cleanFiles(dir, suffixes) {
	let names;
	try {
		names = await (0, node_fs_promises.readdir)(dir);
	} catch {
		return;
	}
	await Promise.all(names.filter((f) => suffixes.some((s) => f.endsWith(s))).map((f) => (0, node_fs_promises.rm)(node_path.default.join(dir, f), { force: true })));
}
// src/parser/share-links.ts
/**
* 分享链接（含整段 base64 订阅）→ Clash 节点。
* linkToClash 的入参是字符串数组，所以这里按行拆分；整段 base64 由它内部拼接、解码。
*/
function parseShareLinks(text) {
	if (looksLikeClashYaml(text)) return {
		proxies: parseClashYaml(text),
		skipped: 0
	};
	const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	if (lines.length === 0) return {
		proxies: [],
		skipped: 0
	};
	const inputLines = require_converter.tryDecodeBase64SubscriptionLinks(lines) ?? lines;
	let skipped = 0;
	const origError = console.error;
	const origWarn = console.warn;
	console.error = () => {
		skipped++;
	};
	console.warn = () => {};
	let result;
	try {
		result = require_converter.linkToClash(inputLines, "proxies");
	} finally {
		console.error = origError;
		console.warn = origWarn;
	}
	if (!result.success) {
		require_logger.logger.warn("[parse] linkToClash 未得到有效节点");
		return {
			proxies: [],
			skipped
		};
	}
	try {
		return {
			proxies: parseClashYaml(result.data),
			skipped
		};
	} catch (e) {
		require_logger.logger.error(`[parse] linkToClash 输出无法解析为 YAML: ${e.message}`);
		return {
			proxies: [],
			skipped
		};
	}
}
// src/parser/index.ts
/** 按 provider.type 分发；类型和实际内容不符时互相兜底。 */
function parseProviderText(type, text) {
	if (type === "yaml") {
		try {
			const proxies = parseClashYaml(text);
			if (proxies.length > 0 || looksLikeClashYaml(text)) return {
				proxies,
				skipped: 0
			};
		} catch {}
		return parseShareLinks(text);
	}
	return parseShareLinks(text);
}
// src/dedupe/key.ts
function s(v) {
	return v == null ? "" : String(v);
}
/** 认证字段：随协议不同。 */
function authPart(p) {
	switch (String(p.type).toLowerCase()) {
		case "vmess":
		case "vless": return s(p.uuid).toLowerCase();
		case "trojan":
		case "ss":
		case "ssr":
		case "hysteria2":
		case "anytls": return s(p.password);
		case "tuic": return `${s(p.uuid).toLowerCase()}:${s(p.password)}`;
		case "hysteria": return s(p["auth-str"] ?? p.auth ?? p["auth_str"]);
		case "wireguard": return s(p["public-key"]);
		case "http":
		case "socks5": return `${s(p.username)}:${s(p.password)}`;
		default: return s(p.uuid ?? p.password);
	}
}
function wsPath(p) {
	const opts = p["ws-opts"];
	if (opts && typeof opts === "object") {
		const path = opts.path;
		if (path != null && path !== "") return String(path);
	}
	return "";
}
/** type | server(小写) | port | (password 或 uuid) | ws-path(有则加入) */
function dedupeKey(p) {
	const parts = [
		s(p.type).toLowerCase(),
		s(p.server).toLowerCase(),
		s(p.port),
		authPart(p)
	];
	const ws = wsPath(p);
	if (ws) parts.push(`ws:${ws}`);
	return parts.join("|");
}
// src/dedupe/index.ts
/**
* 全局去重（保留首次出现者）+ 全局 name 唯一。
* 输入顺序即优先级：先出现的 provider、再按其内部顺序。
* 不修改入参对象。
*/
function dedupeProxies(inputs) {
	const seenKeys = /* @__PURE__ */ new Set();
	const usedNames = /* @__PURE__ */ new Set();
	const items = [];
	let total = 0;
	let renamed = 0;
	for (const { provider, proxies } of inputs) for (const original of proxies) {
		total++;
		const key = dedupeKey(original);
		if (seenKeys.has(key)) continue;
		seenKeys.add(key);
		const proxy = { ...original };
		const base = String(proxy.name ?? "").trim() || `${proxy.type}-${proxy.server}:${proxy.port}`;
		let name = base;
		for (let n = 2; usedNames.has(name); n++) name = `${base}-${n}`;
		if (name !== base) renamed++;
		usedNames.add(name);
		proxy.name = name;
		items.push({
			proxy,
			provider
		});
	}
	return {
		items,
		stats: {
			total,
			unique: items.length,
			duplicates: total - items.length,
			renamed
		}
	};
}
// src/dedupe/meta.ts
const NODP_META_FILE = ".nodp-meta.json";
function isRecord$2(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** 写入每个 nodp 文件内「节点 name → provider」的映射。 */
async function writeNodpMeta(dir, files) {
	const data = {
		version: 1,
		files
	};
	await (0, node_fs_promises.mkdir)(dir, { recursive: true });
	await (0, node_fs_promises.writeFile)(node_path.default.join(dir, NODP_META_FILE), `${JSON.stringify(data, null, 2)}\n`, "utf8");
}
async function readNodpMeta(dir) {
	const file = node_path.default.join(dir, NODP_META_FILE);
	let raw;
	try {
		raw = await (0, node_fs_promises.readFile)(file, "utf8");
	} catch (e) {
		if (e.code === "ENOENT") return {};
		throw e;
	}
	let data;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new Error(`nodp 元数据不是合法 JSON: ${file}`);
	}
	if (!isRecord$2(data) || data.version !== 1 || !isRecord$2(data.files)) throw new Error(`nodp 元数据格式不受支持: ${file}`);
	const result = {};
	for (const [key, value] of Object.entries(data.files)) {
		if (!isRecord$2(value)) continue;
		const providers = {};
		for (const [name, provider] of Object.entries(value)) if (typeof provider === "string") providers[name] = provider;
		result[key] = providers;
	}
	return result;
}
// src/dedupe/stage.ts
/**
* Stage 2：读 download 目录里的文件 → 解析 → 全局去重 → 分组 → output/nodp/{key}_nodp.yaml
* 文件位置由 planDownloads 重新计算得到（和 Stage 1 一致），不靠文件名前缀匹配。
*/
async function dedupeProviders(config) {
	const plan = planDownloads(config.providers);
	const activeProviders = config.providers.filter((provider) => provider.mode !== "unused");
	const inputs = activeProviders.map((p) => ({
		provider: p.name,
		proxies: []
	}));
	const byName = new Map(inputs.map((i) => [i.provider, i]));
	for (const item of plan) {
		if (!byName.has(item.provider)) continue;
		const file = node_path.default.join(config.downloadDir, item.fileName);
		let text;
		try {
			text = await (0, node_fs_promises.readFile)(file, "utf8");
		} catch {
			require_logger.logger.warn(`[dedupe] 找不到 ${file}，跳过（先运行 download？）`);
			continue;
		}
		try {
			const { proxies, skipped } = parseProviderText(item.type, text);
			require_logger.logger.info(`[dedupe] ${item.fileName}: ${proxies.length} 个节点` + (skipped ? `，跳过 ${skipped} 行不支持的链接` : ""));
			byName.get(item.provider).proxies.push(...proxies);
		} catch (e) {
			require_logger.logger.warn(`[dedupe] 解析 ${item.fileName} 失败: ${e.message}`);
		}
	}
	const { items, stats } = dedupeProxies(inputs);
	const groups = groupProxies(items, config.group.by, config.group.regionRules);
	const modeByProvider = new Map(config.providers.map((provider) => [provider.name, provider.mode]));
	const skipTestNodes = items.filter((item) => modeByProvider.get(item.provider) === "skipTest").length;
	const providerByNode = new Map(items.map((item) => [item.proxy.name, item.provider]));
	const dir = node_path.default.join(config.outputDir, "nodp");
	await cleanFiles(dir, ["_nodp.yaml"]);
	const files = [];
	const meta = {};
	for (const [key, proxies] of groups) {
		const fileKey = sanitizeFileName(key);
		const file = node_path.default.join(dir, `${fileKey}_nodp.yaml`);
		await writeProxyFile(file, proxies);
		files.push({
			key,
			path: file,
			count: proxies.length
		});
		const providers = {};
		for (const proxy of proxies) {
			const provider = providerByNode.get(proxy.name);
			if (provider) providers[proxy.name] = provider;
		}
		meta[fileKey] = providers;
	}
	await writeNodpMeta(dir, meta);
	const unusedProviders = config.providers.length - activeProviders.length;
	require_logger.logger.info(`[dedupe] 共 ${stats.total} 个，去重后 ${stats.unique} 个（重复 ${stats.duplicates}，重名改名 ${stats.renamed}），按 ${config.group.by} 分成 ${files.length} 组；unused provider ${unusedProviders} 个，skipTest 节点 ${skipTestNodes} 个`);
	return {
		...stats,
		groupBy: config.group.by,
		unusedProviders,
		skipTestNodes,
		files
	};
}
// src/downloader/index.ts
function looksLikeHtml(text) {
	return /^\s*<(?:!doctype|html)/i.test(text);
}
async function cachedAgeMs(file, interval) {
	if (interval <= 0) return null;
	try {
		const info = await (0, node_fs_promises.stat)(file);
		if (!info.isFile() || info.size === 0) return null;
		const rawAgeMs = Date.now() - info.mtimeMs;
		const ageMs = rawAgeMs < 0 && rawAgeMs > -5e3 ? 0 : rawAgeMs;
		if (ageMs < 0 || ageMs >= interval) return null;
		return ageMs;
	} catch {
		return null;
	}
}
async function downloadProviders(config, options = {}) {
	const plan = planDownloads(config.providers);
	await (0, node_fs_promises.mkdir)(config.downloadDir, { recursive: true });
	const needProxy = plan.some((it) => require_github.resolveSource(it.url).kind === "github");
	let proxies = options.proxies;
	if (!proxies && needProxy) try {
		proxies = await require_github_proxy.getRankedGithubProxies(config.githubProxyConfig, {
			skipApiFailed: options.skipApiFailed,
			fetchImpl: options.fetchImpl
		});
	} catch (e) {
		require_logger.logger.warn(`[download] 获取 GitHub 代理失败，GitHub 地址将直连: ${require_fetch.describeError(e)}`);
	}
	const proxyList = proxies ?? [];
	const maxAttempts = options.maxProxyAttempts ?? 8;
	const timeout = options.timeout ?? 2e4;
	const updateInterval = options.updateInterval ?? config.downloadUpdateInterval;
	const results = await require_pool.pool(plan, options.concurrency ?? 4, async (item) => {
		const dest = node_path.default.join(config.downloadDir, item.fileName);
		const src = require_github.resolveSource(item.url);
		const ageMs = await cachedAgeMs(dest, updateInterval);
		if (ageMs !== null) {
			require_logger.logger.info(`[download] ${item.fileName} ← cache（${Math.round(ageMs / 1e3)}s 前）`);
			return {
				provider: item.provider,
				url: item.url,
				fileName: item.fileName,
				path: dest,
				ok: true,
				via: "cache"
			};
		}
		const attempts = [];
		if (src.kind === "github") {
			for (const p of proxyList.slice(0, maxAttempts)) attempts.push({
				url: require_github.applyProxy(p.url, src.url),
				via: p.url
			});
			attempts.push({
				url: src.url,
				via: "direct"
			});
			if (item.url !== src.url) attempts.push({
				url: item.url,
				via: "original"
			});
		} else attempts.push({
			url: item.url,
			via: "direct"
		});
		let lastError = "";
		for (const a of attempts) try {
			const res = await require_fetch.fetchText(a.url, {
				timeout,
				fetchImpl: options.fetchImpl
			});
			if (!res.ok) {
				lastError = `HTTP ${res.status} (${a.via})`;
				continue;
			}
			if (!res.text.trim() || looksLikeHtml(res.text)) {
				lastError = `内容为空或是 HTML 页面 (${a.via})`;
				continue;
			}
			await (0, node_fs_promises.writeFile)(dest, res.text, "utf8");
			require_logger.logger.info(`[download] ${item.fileName} ← ${a.via}`);
			return {
				provider: item.provider,
				url: item.url,
				fileName: item.fileName,
				path: dest,
				ok: true,
				via: a.via
			};
		} catch (e) {
			lastError = `${require_fetch.describeError(e)} (${a.via})`;
		}
		require_logger.logger.warn(`[download] 失败 ${item.url}: ${lastError}`);
		return {
			provider: item.provider,
			url: item.url,
			fileName: item.fileName,
			path: dest,
			ok: false,
			error: lastError
		};
	});
	const ok = results.filter((r) => r.ok).length;
	const cached = results.filter((r) => r.via === "cache").length;
	require_logger.logger.info(`[download] 完成：成功 ${ok}（缓存 ${cached}），失败 ${results.length - ok}`);
	return results;
}
// src/sources/index.ts
const DEFAULT_SOURCE_ID = "custom";
const implicitCustom = () => ({
	type: "config",
	useTested: false,
	testBeforeGenerate: false
});
function formatZodError(error, file) {
	return `providers 文件校验失败 ${file}\n${error.issues.map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`).join("\n")}`;
}
function validateSourceId(id) {
	const value = id.trim();
	if (!value) throw new Error("source 不能为空");
	if (value === "." || value === "..") throw new Error(`source 不能是 ${value}`);
	if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new Error(`source 只能包含字母、数字、点、下划线、短横线: ${value}`);
	return value;
}
function sourceSetting(config, id) {
	const sourceId = validateSourceId(id);
	const configured = config.sources[sourceId];
	if (configured) return configured;
	if (sourceId === "custom") return implicitCustom();
	throw new Error(`未配置 source: ${sourceId}。请在 config.yaml.sources 中添加，或使用 custom`);
}
async function loadProvidersFile(file) {
	let text;
	try {
		text = await (0, node_fs_promises.readFile)(file, "utf8");
	} catch (e) {
		throw new Error(`无法读取 providers 文件 ${file}: ${e.message}`);
	}
	let raw;
	try {
		raw = (0, js_yaml.load)(text, { json: true });
	} catch (e) {
		throw new Error(`providers 文件不是合法 YAML ${file}: ${e.message}`);
	}
	try {
		return require_github_proxy.ProviderListSchema.parse(raw);
	} catch (e) {
		if (e.issues) throw new Error(formatZodError(e, file));
		throw e;
	}
}
async function flclashProviders(deps) {
	const generated = await (deps.genFlclash?.() ?? require_fetchFlclashnode.genFlclashNode(void 0));
	if (generated.length === 0) throw new Error("genFlclashNode() 未返回任何 provider");
	const providers = generated.map((item) => ({
		name: item.name,
		type: item.type === "base64" ? "base64" : "yaml",
		url: item.url,
		mode: "normal"
	}));
	return require_github_proxy.ProviderListSchema.parse(providers);
}
async function resolveProviderSource(config, id = DEFAULT_SOURCE_ID, deps = {}) {
	const sourceId = validateSourceId(id);
	const setting = sourceSetting(config, sourceId);
	let providers;
	if (setting.type === "config") providers = config.providers;
	else if (setting.type === "flclash") providers = await flclashProviders(deps);
	else {
		if (!setting.providersFile) throw new Error(`source ${sourceId} 未配置 providersFile`);
		providers = await loadProvidersFile(setting.providersFile);
	}
	return {
		id: sourceId,
		setting,
		providers,
		mainProviders: config.providers.filter((provider) => provider.main),
		config: {
			...config,
			providers,
			outputDir: node_path.default.join(config.outputDir, sourceId)
		}
	};
}
// src/tester/manifest.ts
const TESTED_MANIFEST_FILE = ".manifest.json";
let tmpSequence$1 = 0;
function hashText(text) {
	return (0, node_crypto.createHash)("sha256").update(text).digest("hex");
}
function providersHash(providers) {
	return hashText(JSON.stringify(providers.map((provider) => ({
		name: provider.name,
		type: provider.type,
		url: provider.url,
		mode: provider.mode,
		main: Boolean(provider.main)
	}))));
}
function testConfigHash(config) {
	return hashText(JSON.stringify({
		engine: config.test.engine,
		url: config.test.url,
		timeout: config.test.timeout,
		concurrency: config.test.concurrency,
		cacheFingerprint: config.test.cacheFingerprint,
		mihomoPath: config.test.mihomoPath,
		mihomoPaths: config.test.mihomoPaths,
		groupBy: config.group.by
	}));
}
function manifestFile(dir) {
	return node_path.default.join(dir, TESTED_MANIFEST_FILE);
}
async function writeFileAtomic(file, text) {
	await (0, node_fs_promises.mkdir)(node_path.default.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${++tmpSequence$1}.tmp`;
	await (0, node_fs_promises.writeFile)(tmp, text, "utf8");
	try {
		await (0, node_fs_promises.rename)(tmp, file);
	} catch {
		await (0, node_fs_promises.rm)(tmp, { force: true }).catch(() => void 0);
		await (0, node_fs_promises.writeFile)(file, text, "utf8");
	}
}
async function writeTestedManifest(dir, manifest) {
	await writeFileAtomic(manifestFile(dir), `${JSON.stringify(manifest, null, 2)}\n`);
}
function isRecord$1(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isEngine$1(value) {
	return value === "mihomo" || value === "tcp";
}
function parseFile(value) {
	if (!isRecord$1(value)) return null;
	const { key, yaml, report, total, ok, bypassed, engine, sha256, reportSha256 } = value;
	if (typeof key !== "string" || typeof yaml !== "string" || typeof report !== "string" || typeof total !== "number" || typeof ok !== "number" || typeof bypassed !== "number" || !isEngine$1(engine) || typeof sha256 !== "string" || typeof reportSha256 !== "string") return null;
	return {
		key,
		yaml,
		report,
		total,
		ok,
		bypassed,
		engine,
		sha256,
		reportSha256
	};
}
async function readTestedManifest(dir) {
	let raw;
	try {
		raw = await (0, node_fs_promises.readFile)(manifestFile(dir), "utf8");
	} catch (e) {
		if (e.code === "ENOENT") return null;
		throw e;
	}
	let data;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new Error(`tested manifest 不是合法 JSON: ${manifestFile(dir)}`);
	}
	if (!isRecord$1(data) || data.version !== 1 || typeof data.source !== "string" || typeof data.epoch !== "number" || typeof data.generatedAt !== "string" || typeof data.providersHash !== "string" || typeof data.testHash !== "string" || !Array.isArray(data.files)) throw new Error(`tested manifest 格式不受支持: ${manifestFile(dir)}`);
	const files = [];
	for (const value of data.files) {
		const file = parseFile(value);
		if (file) files.push(file);
	}
	return {
		version: 1,
		source: data.source,
		epoch: data.epoch,
		generatedAt: data.generatedAt,
		providersHash: data.providersHash,
		testHash: data.testHash,
		files
	};
}
async function hashFile(file) {
	return hashText(await (0, node_fs_promises.readFile)(file, "utf8"));
}
// src/tester/cache.ts
const CACHE_VERSION = 3;
let tmpSequence = 0;
function testCacheFile(dir) {
	return node_path.default.join(dir, ".test-cache.json");
}
function fingerprintText(text) {
	return (0, node_crypto.createHash)("sha256").update(text).digest("hex");
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isEngine(value) {
	return value === "mihomo" || value === "tcp";
}
function parseEntry(value) {
	if (!isRecord(value)) return null;
	const { at, requestedEngine, engine, testUrl, timeoutMs, providerModesHash, testHash, fingerprint, total, ok, bypassed } = value;
	if (typeof at !== "number" || !Number.isFinite(at) || !isEngine(requestedEngine) || !isEngine(engine) || typeof testUrl !== "string" || typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || typeof providerModesHash !== "string" || typeof testHash !== "string" || typeof total !== "number" || !Number.isFinite(total) || typeof ok !== "number" || !Number.isFinite(ok) || typeof bypassed !== "number" || !Number.isFinite(bypassed) || fingerprint !== void 0 && typeof fingerprint !== "string") return null;
	return {
		at,
		requestedEngine,
		engine,
		testUrl,
		timeoutMs,
		providerModesHash,
		testHash,
		total,
		ok,
		bypassed,
		...typeof fingerprint === "string" ? { fingerprint } : {}
	};
}
async function loadTestCache(dir) {
	const file = testCacheFile(dir);
	let raw;
	try {
		raw = await (0, node_fs_promises.readFile)(file, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return /* @__PURE__ */ new Map();
		throw error;
	}
	let data;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new Error(`测速缓存不是合法 JSON: ${file}`);
	}
	if (!isRecord(data) || data.version !== CACHE_VERSION || !isRecord(data.files)) throw new Error(`测速缓存格式不受支持: ${file}`);
	const entries = /* @__PURE__ */ new Map();
	for (const [key, value] of Object.entries(data.files)) {
		const entry = parseEntry(value);
		if (entry) entries.set(key, entry);
	}
	return entries;
}
async function saveTestCache(dir, entries) {
	const file = testCacheFile(dir);
	const data = {
		version: CACHE_VERSION,
		files: Object.fromEntries(entries)
	};
	const text = `${JSON.stringify(data, null, 2)}\n`;
	await (0, node_fs_promises.mkdir)(dir, { recursive: true });
	const tmp = `${file}.${process.pid}.${++tmpSequence}.tmp`;
	await (0, node_fs_promises.writeFile)(tmp, text, "utf8");
	try {
		await (0, node_fs_promises.rename)(tmp, file);
	} catch {
		await (0, node_fs_promises.rm)(tmp, { force: true }).catch(() => void 0);
		await (0, node_fs_promises.writeFile)(file, text, "utf8");
	}
}
/** 返回缓存年龄；不满足条件返回 null。 */
function testCacheAge(entry, opts) {
	if (opts.interval <= 0) return null;
	if (entry.requestedEngine !== opts.requestedEngine) return null;
	if (entry.testUrl !== opts.testUrl) return null;
	if (entry.timeoutMs !== opts.timeoutMs) return null;
	if (entry.providerModesHash !== opts.providerModesHash) return null;
	if (entry.testHash !== opts.testHash) return null;
	if (opts.fingerprint !== void 0 && entry.fingerprint !== opts.fingerprint) return null;
	const ageMs = opts.now - entry.at;
	if (ageMs < 0 || ageMs >= opts.interval) return null;
	return ageMs;
}
// src/tester/mihomo.ts
const START_TIMEOUT = 15e3;
/** mihomo 因个别节点配置非法而启动失败时，最多剔除多少次后重试 */
const MAX_INVALID_RETRIES = 50;
/** 临时测速配置中除 controller 和 proxies 外的固定项。 */
const MIHOMO_TEST_CONFIG = {
	"allow-lan": false,
	mode: "rule",
	"log-level": "error",
	ipv6: true
};
function isMihomoAvailable(mihomoPath, deps = {}) {
	const r = (deps.spawnSync ?? node_child_process.spawnSync)(mihomoPath, ["-v"], {
		timeout: 5e3,
		stdio: "ignore"
	});
	return !r.error && r.status === 0;
}
function getFreePort() {
	return new Promise((resolve, reject) => {
		const srv = node_net.default.createServer();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
	});
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function startMihomo(bin, dir, cfgFile, port, secret, deps, signal) {
	return new Promise((resolve) => {
		const spawnImpl = deps.spawn ?? node_child_process.spawn;
		const fetchImpl = deps.fetchImpl ?? fetch;
		const startTimeout = deps.startTimeoutMs ?? START_TIMEOUT;
		const pollMs = deps.startPollMs ?? 200;
		const child = spawnImpl(bin, [
			"-d",
			dir,
			"-f",
			cfgFile
		], { stdio: [
			"ignore",
			"pipe",
			"pipe"
		] });
		let output = "";
		let settled = false;
		const finish = (r) => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			resolve(r);
		};
		const onAbort = () => {
			child.kill("SIGKILL");
			finish({
				ok: false,
				output: "已取消"
			});
		};
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		const onData = (b) => {
			output = (output + b.toString()).slice(-2e4);
		};
		child.stdout?.on("data", onData);
		child.stderr?.on("data", onData);
		child.once("exit", () => finish({
			ok: false,
			output
		}));
		child.once("error", (e) => finish({
			ok: false,
			output: String(e)
		}));
		(async () => {
			const deadline = Date.now() + startTimeout;
			while (!settled && Date.now() < deadline) {
				try {
					if ((await fetchImpl(`http://127.0.0.1:${port}/version`, {
						headers: { authorization: `Bearer ${secret}` },
						signal: AbortSignal.timeout(1e3)
					})).ok) return finish({
						ok: true,
						child
					});
				} catch {}
				await sleep(pollMs);
			}
			if (!settled) {
				child.kill("SIGKILL");
				finish({
					ok: false,
					output: `${output}\n(等待 external-controller 超时)`
				});
			}
		})();
	});
}
async function stopChild(child) {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise((r) => child.once("exit", () => r()));
	child.kill("SIGTERM");
	const killer = setTimeout(() => child.kill("SIGKILL"), 2e3);
	await Promise.race([exited, sleep(3e3)]);
	clearTimeout(killer);
}
/**
* 用 mihomo 内核测试：生成临时配置（节点改名为 p0、p1…，规避特殊字符），启动内核，
* 并发调用 /proxies/{name}/delay，结束后关闭进程并清理临时目录。
* 返回数组与入参 proxies 一一对应。
*/
async function testWithMihomo(proxies, opts, deps = {}) {
	if (opts.signal?.aborted) {
		const error = /* @__PURE__ */ new Error("测速任务已取消");
		error.name = "AbortError";
		throw error;
	}
	const results = new Array(proxies.length);
	let active = proxies.map((p, i) => ({
		p,
		i
	}));
	if (active.length === 0) return [];
	const fetchImpl = deps.fetchImpl ?? fetch;
	const dir = await (0, node_fs_promises.mkdtemp)(node_path.default.join((0, node_os.tmpdir)(), "clash-agg-"));
	let child;
	const killOnExit = () => child?.kill("SIGKILL");
	process.once("exit", killOnExit);
	try {
		const port = await getFreePort();
		const secret = (0, node_crypto.randomBytes)(8).toString("hex");
		const cfgFile = node_path.default.join(dir, "config.yaml");
		for (let attempt = 0;; attempt++) {
			if (active.length === 0) return results;
			const cfg = {
				"external-controller": `127.0.0.1:${port}`,
				secret,
				...MIHOMO_TEST_CONFIG,
				proxies: active.map(({ p }, n) => ({
					...p,
					name: `p${n}`
				})),
				rules: ["MATCH,DIRECT"]
			};
			await (0, node_fs_promises.writeFile)(cfgFile, (0, js_yaml.dump)(cfg, {
				noRefs: true,
				lineWidth: -1
			}), "utf8");
			const started = await startMihomo(opts.mihomoPath, dir, cfgFile, port, secret, deps, opts.signal);
			if (started.ok) {
				child = started.child;
				break;
			}
			if (opts.signal?.aborted) {
				const error = /* @__PURE__ */ new Error("测速任务已取消");
				error.name = "AbortError";
				throw error;
			}
			const m = /proxy (\d+):/.exec(started.output);
			const idx = m ? Number(m[1]) : -1;
			if (attempt < MAX_INVALID_RETRIES && idx >= 0 && idx < active.length) {
				const bad = active[idx];
				results[bad.i] = {
					ok: false,
					error: "mihomo 不接受此节点配置"
				};
				active = active.filter((_, k) => k !== idx);
				require_logger.logger.debug(`[test] 剔除非法节点 ${bad.p.name}`);
				continue;
			}
			throw new Error(`mihomo 启动失败:\n${started.output.trim().split("\n").slice(-8).join("\n")}`);
		}
		const auth = { authorization: `Bearer ${secret}` };
		await require_pool.pool(active, opts.concurrency, async ({ i }, n) => {
			const q = new URLSearchParams({
				url: opts.url,
				timeout: String(opts.timeout)
			});
			try {
				const res = await fetchImpl(`http://127.0.0.1:${port}/proxies/p${n}/delay?${q}`, {
					headers: auth,
					signal: opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(opts.timeout + 3e3)]) : AbortSignal.timeout(opts.timeout + 3e3)
				});
				const body = await res.json().catch(() => ({}));
				results[i] = res.ok && typeof body.delay === "number" && body.delay > 0 ? {
					ok: true,
					latency: body.delay
				} : {
					ok: false,
					error: body.message ?? `HTTP ${res.status}`
				};
			} catch (e) {
				results[i] = {
					ok: false,
					error: require_fetch.describeError(e)
				};
			}
		});
		if (opts.signal?.aborted) {
			const error = /* @__PURE__ */ new Error("测速任务已取消");
			error.name = "AbortError";
			throw error;
		}
		return results;
	} finally {
		process.removeListener("exit", killOnExit);
		if (child) await stopChild(child);
		await (0, node_fs_promises.rm)(dir, {
			recursive: true,
			force: true
		});
	}
}
// src/tester/mihomo-binary.ts
/**
* 候选顺序：
* 1. 当前平台的 mihomoPaths 数组（按配置顺序）
* 2. 兼容旧配置的 mihomoPath
* 3. PATH 中的 mihomo
*/
function mihomoCandidates(test, platform = process.platform) {
	const osKey = platform === "win32" ? "windows" : "linux";
	const out = [];
	for (const binary of test.mihomoPaths[osKey]) out.push({
		binary,
		source: osKey
	});
	const legacy = test.mihomoPath.trim();
	if (legacy && legacy !== "mihomo") out.push({
		binary: legacy,
		source: "mihomoPath"
	});
	if (!out.some((item) => item.binary === "mihomo")) out.push({
		binary: "mihomo",
		source: "path"
	});
	const seen = /* @__PURE__ */ new Set();
	return out.filter((item) => {
		if (seen.has(item.binary)) return false;
		seen.add(item.binary);
		return true;
	});
}
function resolveMihomoBinary(test, options = {}) {
	const isAvailable = options.isAvailable ?? ((binary) => isMihomoAvailable(binary, options.deps));
	for (const candidate of mihomoCandidates(test, options.platform)) if (isAvailable(candidate.binary)) return candidate;
	return null;
}
// src/tester/tcp.ts
/** 基于 UDP/QUIC 的协议，TCP 探测没有意义 */
const UDP_TYPES = /* @__PURE__ */ new Set([
	"hysteria",
	"hysteria2",
	"tuic",
	"wireguard"
]);
function tcpConnect(host, port, timeout, signal) {
	return new Promise((resolve, reject) => {
		const start = performance.now();
		const socket = node_net.default.connect({
			host,
			port
		});
		const done = (err) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			socket.destroy();
			if (err) reject(err);
			else resolve(Math.round(performance.now() - start));
		};
		const timer = setTimeout(() => done(/* @__PURE__ */ new Error("timeout")), timeout);
		const onAbort = () => {
			const error = /* @__PURE__ */ new Error("测速任务已取消");
			error.name = "AbortError";
			done(error);
		};
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		socket.once("connect", () => done());
		socket.once("error", (e) => done(e));
	});
}
/** 降级方案：只判断 server:port 的 TCP 是否可连，不代表代理本身可用。 */
async function testWithTcp(proxies, opts) {
	return require_pool.pool(proxies, opts.concurrency, async (p) => {
		if (opts.signal?.aborted) {
			const error = /* @__PURE__ */ new Error("测速任务已取消");
			error.name = "AbortError";
			throw error;
		}
		if (UDP_TYPES.has(String(p.type).toLowerCase())) return {
			ok: false,
			skipped: true,
			error: `tcp 引擎无法测试 ${p.type}`
		};
		try {
			return {
				ok: true,
				latency: await tcpConnect(String(p.server), Number(p.port), opts.timeout, opts.signal)
			};
		} catch (e) {
			return {
				ok: false,
				error: e.message
			};
		}
	});
}
// src/tester/index.ts
function errorMessage(e) {
	return e instanceof Error ? e.message : String(e);
}
function abortError() {
	const error = /* @__PURE__ */ new Error("测速任务已取消");
	error.name = "AbortError";
	return error;
}
function throwIfAborted(signal) {
	if (signal?.aborted) throw abortError();
}
const injectionIds = /* @__PURE__ */ new WeakMap();
let nextInjectionId = 1;
let nextSnapshot = 1;
function injectionId(value) {
	if (!value) return "-";
	let id = injectionIds.get(value);
	if (id === void 0) {
		id = nextInjectionId++;
		injectionIds.set(value, id);
	}
	return String(id);
}
async function testRunKey(config, options) {
	const nodpDir = node_path.default.join(config.outputDir, "nodp");
	const names = await listFiles(nodpDir, "_nodp.yaml");
	const files = await Promise.all(names.map(async (name) => {
		const info = await (0, node_fs_promises.stat)(node_path.default.join(nodpDir, name));
		return {
			name,
			size: info.size,
			mtimeMs: info.mtimeMs
		};
	}));
	const meta = await (0, node_fs_promises.stat)(node_path.default.join(nodpDir, NODP_META_FILE)).catch(() => null);
	return `testProxies\n${JSON.stringify({
		outputDir: node_path.default.resolve(config.outputDir),
		updateIntervalMs: config.updateInterval,
		requestedEngine: options.engine ?? config.test.engine,
		force: Boolean(options.force),
		test: config.test,
		providers: config.providers.map(({ name, mode }) => ({
			name,
			mode
		})),
		files,
		meta: meta ? {
			size: meta.size,
			mtimeMs: meta.mtimeMs
		} : null,
		injections: [injectionId(options.tcpTest), injectionId(options.mihomoDeps)]
	})}`;
}
function testConfigSnapshot(requestedEngine, t, providers, updateIntervalMs, cacheFingerprint, force) {
	return {
		requestedEngine,
		testUrl: t.url,
		timeoutMs: t.timeout,
		concurrency: t.concurrency,
		updateIntervalMs,
		cacheFingerprint,
		force,
		providerModes: Object.fromEntries(providers.map((provider) => [provider.name, provider.mode])),
		...requestedEngine === "mihomo" ? { mihomo: MIHOMO_TEST_CONFIG } : {}
	};
}
function providerModesHash(proxies, providerByNode, modeByProvider) {
	const pairs = /* @__PURE__ */ new Set();
	for (const proxy of proxies) {
		const provider = providerByNode?.[proxy.name];
		const mode = provider ? modeByProvider.get(provider) ?? "normal" : "normal";
		pairs.add(`${provider ?? ""}:${mode}`);
	}
	return fingerprintText([...pairs].sort().join("\n"));
}
async function fileExists(file) {
	try {
		return (await (0, node_fs_promises.stat)(file)).isFile();
	} catch {
		return false;
	}
}
/** 删除已不存在的 _nodp.yaml 对应的 tested 产物。 */
async function cleanupOrphanFiles(testedDir, keys) {
	for (const suffix of ["_tested.yaml", "_tested.report.json"]) for (const name of await listFiles(testedDir, suffix)) {
		const key = name.slice(0, -suffix.length);
		if (!keys.has(key)) await (0, node_fs_promises.rm)(node_path.default.join(testedDir, name), { force: true });
	}
}
function cleanupOrphanCache(cache, keys) {
	let dirty = false;
	for (const key of [...cache.keys()]) if (!keys.has(key)) {
		cache.delete(key);
		dirty = true;
	}
	return dirty;
}
async function persistCacheIfNeeded(testedDir, cache, interval, dirty) {
	if (interval > 0 && dirty) try {
		await saveTestCache(testedDir, cache);
	} catch (e) {
		require_logger.logger.warn(`[test] 写入测速缓存失败: ${errorMessage(e)}`);
	}
}
function flatTestedPaths(testedDir, key) {
	return {
		yaml: `${key}_tested.yaml`,
		report: `${key}_tested.report.json`
	};
}
function snapshotId(options) {
	return `${String(options.epoch ?? 0).padStart(6, "0")}-${Date.now()}-${process.pid}-${++nextSnapshot}`;
}
async function copyFileAtomic(source, dest) {
	await writeFileAtomic(dest, await (0, node_fs_promises.readFile)(source, "utf8"));
}
async function cleanupSnapshots(testedDir, keep) {
	const root = node_path.default.join(testedDir, ".snapshots");
	let names;
	try {
		names = await (0, node_fs_promises.readdir)(root);
	} catch {
		return;
	}
	const keepSet = /* @__PURE__ */ new Set();
	if (keep) keepSet.add(keep);
	const previous = names.filter((name) => name !== keep).sort().at(-1);
	if (previous) keepSet.add(previous);
	await Promise.all(names.filter((name) => !keepSet.has(name)).map((name) => (0, node_fs_promises.rm)(node_path.default.join(root, name), {
		recursive: true,
		force: true
	})));
}
async function writeManifest(testedDir, config, options, files, refs) {
	const manifestFiles = await Promise.all(files.map(async (file) => {
		const ref = refs?.get(file.key) ?? {
			yaml: node_path.default.basename(file.path),
			report: node_path.default.basename(file.reportPath)
		};
		const yamlPath = node_path.default.join(testedDir, ref.yaml);
		const reportPath = node_path.default.join(testedDir, ref.report);
		return {
			key: file.key,
			yaml: ref.yaml,
			report: ref.report,
			total: file.total,
			ok: file.ok,
			bypassed: file.bypassed,
			engine: file.engine,
			sha256: await hashFile(yamlPath),
			reportSha256: await hashFile(reportPath)
		};
	}));
	await writeTestedManifest(testedDir, {
		version: 1,
		source: options.sourceId ?? "custom",
		epoch: options.epoch ?? 0,
		generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		providersHash: providersHash(config.providers),
		testHash: testConfigHash(config),
		files: manifestFiles
	});
}
async function manifestMatches(testedDir, config, options, files) {
	const manifest = await readTestedManifest(testedDir).catch(() => null);
	if (!manifest) return false;
	if (manifest.source !== (options.sourceId ?? "custom")) return false;
	if (manifest.providersHash !== providersHash(config.providers)) return false;
	if (manifest.testHash !== testConfigHash(config)) return false;
	if (manifest.files.length !== files.length) return false;
	const expected = new Map(files.map((file) => [file.key, file]));
	for (const item of manifest.files) {
		const file = expected.get(item.key);
		if (!file || item.total !== file.total || item.ok !== file.ok) return false;
		if (item.bypassed !== file.bypassed || item.engine !== file.engine) return false;
		if (await hashFile(node_path.default.join(testedDir, item.yaml)).catch(() => null) !== item.sha256) return false;
		if (await hashFile(node_path.default.join(testedDir, item.report)).catch(() => null) !== item.reportSha256) return false;
	}
	return true;
}
/**
* Stage 3：读 output/nodp/*_nodp.yaml → 按文件判断缓存 → 只测未命中文件 →
* 写 output/tested/{key}_tested.yaml 和 {key}_tested.report.json。
* 所有未命中文件的节点一起测，只启动一次内核。
* 同一进程内，相同有效配置和输入文件的并发调用共享同一个执行结果。
*/
async function testProxies(config, options = {}) {
	const key = await testRunKey(config, options);
	return require_single_flight.singleFlight(key, () => runTestProxies(config, options));
}
async function runTestProxies(config, options) {
	throwIfAborted(options.signal);
	const nodpDir = node_path.default.join(config.outputDir, "nodp");
	const testedDir = node_path.default.join(config.outputDir, "tested");
	const names = await listFiles(nodpDir, "_nodp.yaml");
	const t = config.test;
	const requestedEngine = options.engine ?? t.engine;
	const tcpTest = options.tcpTest ?? testWithTcp;
	const interval = config.updateInterval;
	const useFingerprint = t.cacheFingerprint;
	const now = Date.now();
	const testHash = testConfigHash(config);
	const configSnapshot = testConfigSnapshot(requestedEngine, t, config.providers, interval, useFingerprint, Boolean(options.force));
	require_logger.logger.info(`[test] 配置: ${JSON.stringify(configSnapshot)}`);
	let cache = /* @__PURE__ */ new Map();
	if (interval > 0) try {
		cache = await loadTestCache(testedDir);
	} catch (e) {
		require_logger.logger.warn(`[test] 读取测速缓存失败，忽略: ${errorMessage(e)}`);
		await (0, node_fs_promises.rm)(testCacheFile(testedDir), { force: true }).catch(() => void 0);
	}
	let nodpMeta = {};
	try {
		nodpMeta = await readNodpMeta(nodpDir);
	} catch (e) {
		require_logger.logger.warn(`[test] 读取 nodp 元数据失败，按 normal 处理: ${errorMessage(e)}`);
	}
	const modeByProvider = new Map(config.providers.map((provider) => [provider.name, provider.mode]));
	if (Object.keys(nodpMeta).length === 0 && config.providers.some((provider) => provider.mode === "skipTest")) require_logger.logger.warn("[test] 缺少 nodp 元数据，无法识别 skipTest 来源；请先运行 dedupe，当前按 normal 处理。");
	const inputs = [];
	for (const name of names) {
		const key = name.slice(0, -10);
		const text = await (0, node_fs_promises.readFile)(node_path.default.join(nodpDir, name), "utf8");
		const proxies = parseClashYaml(text);
		const providerByNode = nodpMeta[key];
		const normal = [];
		const bypass = [];
		let unused = 0;
		for (const proxy of proxies) {
			const provider = providerByNode?.[proxy.name];
			const mode = provider ? modeByProvider.get(provider) ?? "normal" : "normal";
			if (mode === "unused") unused++;
			else if (mode === "skipTest") bypass.push(proxy);
			else normal.push(proxy);
		}
		if (unused > 0) require_logger.logger.info(`[test] ${key}: 忽略 unused 节点 ${unused} 个`);
		if (normal.length === 0 && bypass.length === 0) continue;
		inputs.push({
			key,
			normal,
			bypass,
			fingerprint: useFingerprint ? fingerprintText(text) : void 0,
			providerModesHash: providerModesHash(proxies, providerByNode, modeByProvider)
		});
	}
	const keys = new Set(inputs.map((input) => input.key));
	if (inputs.length === 0) {
		require_logger.logger.warn(`[test] ${nodpDir} 下没有 *_nodp.yaml（先运行 dedupe？）`);
		throwIfAborted(options.signal);
		await writeManifest(testedDir, config, options, []);
		await cleanupOrphanFiles(testedDir, /* @__PURE__ */ new Set());
		const dirty = cleanupOrphanCache(cache, /* @__PURE__ */ new Set());
		await persistCacheIfNeeded(testedDir, cache, interval, dirty);
		return {
			engine: requestedEngine,
			files: []
		};
	}
	const cachedByKey = /* @__PURE__ */ new Map();
	const stale = [];
	for (const input of inputs) {
		const entry = cache.get(input.key);
		let ageMs = null;
		if (entry && !options.force) {
			ageMs = testCacheAge(entry, {
				now,
				interval,
				requestedEngine,
				testUrl: t.url,
				timeoutMs: t.timeout,
				providerModesHash: input.providerModesHash,
				testHash,
				fingerprint: input.fingerprint
			});
			if (ageMs !== null) {
				const yamlPath = node_path.default.join(testedDir, `${input.key}_tested.yaml`);
				const reportPath = node_path.default.join(testedDir, `${input.key}_tested.report.json`);
				if (!await fileExists(yamlPath) || !await fileExists(reportPath)) ageMs = null;
			}
		}
		if (entry && ageMs !== null) cachedByKey.set(input.key, {
			entry,
			ageMs
		});
		else {
			stale.push(input);
			cache.delete(input.key);
		}
	}
	if (stale.length === 0) {
		require_logger.logger.info(`[test] 全部命中测速缓存，跳过测速（${inputs.length} 个文件）`);
		const files = inputs.map((input) => {
			const cached = cachedByKey.get(input.key);
			require_logger.logger.info(`[test] ${input.key}: 可用 ${cached.entry.ok}/${cached.entry.total}（缓存，${Math.round(cached.ageMs / 1e3)}s 前${cached.entry.bypassed > 0 ? `，bypass ${cached.entry.bypassed}` : ""}）`);
			return {
				key: input.key,
				total: cached.entry.total,
				ok: cached.entry.ok,
				bypassed: cached.entry.bypassed,
				path: node_path.default.join(testedDir, `${input.key}_tested.yaml`),
				reportPath: node_path.default.join(testedDir, `${input.key}_tested.report.json`),
				engine: cached.entry.engine,
				cached: true,
				cacheAgeMs: cached.ageMs
			};
		});
		throwIfAborted(options.signal);
		if (!await manifestMatches(testedDir, config, options, files)) await writeManifest(testedDir, config, options, files);
		else require_logger.logger.info("[test] 全部命中缓存，保留现有 tested manifest 时间");
		await cleanupOrphanFiles(testedDir, keys);
		const dirty = cleanupOrphanCache(cache, keys);
		await persistCacheIfNeeded(testedDir, cache, interval, dirty);
		throwIfAborted(options.signal);
		return {
			engine: requestedEngine,
			files
		};
	}
	const staleNormalProxies = stale.flatMap((input) => input.normal);
	const staleBypassed = stale.reduce((total, input) => total + input.bypass.length, 0);
	throwIfAborted(options.signal);
	let runEngine = requestedEngine;
	let mihomoBinary;
	if (staleNormalProxies.length > 0 && runEngine === "mihomo") {
		const selected = resolveMihomoBinary(t, { deps: options.mihomoDeps });
		if (selected) {
			mihomoBinary = selected.binary;
			require_logger.logger.info(`[test] mihomo: ${selected.binary}（${selected.source}）`);
		} else {
			require_logger.logger.warn("[test] 未找到可用的 mihomo（mihomoPaths / mihomoPath / PATH 均不可用），降级为 TCP 探测：只能判断端口是否连得通，不代表代理可用。");
			runEngine = "tcp";
		}
	}
	require_logger.logger.info(`[test] engine=${runEngine}，缓存命中 ${cachedByKey.size} 个文件，需测速 ${stale.length} 个文件 / ${staleNormalProxies.length} 个节点，bypass ${staleBypassed} 个节点`);
	let results = [];
	if (staleNormalProxies.length > 0) try {
		if (runEngine === "mihomo") try {
			results = await testWithMihomo(staleNormalProxies, {
				...t,
				mihomoPath: mihomoBinary,
				signal: options.signal
			}, options.mihomoDeps);
		} catch (e) {
			if (options.signal?.aborted || e instanceof Error && e.name === "AbortError") throw e;
			require_logger.logger.warn(`[test] mihomo 测试失败，降级为 TCP 探测: ${errorMessage(e)}`);
			runEngine = "tcp";
			results = await tcpTest(staleNormalProxies, {
				...t,
				signal: options.signal
			});
		}
		else results = await tcpTest(staleNormalProxies, {
			...t,
			signal: options.signal
		});
		throwIfAborted(options.signal);
	} catch (e) {
		if (interval > 0 && !options.signal?.aborted) await saveTestCache(testedDir, cache).catch((saveError) => {
			require_logger.logger.warn(`[test] 写入测速缓存失败: ${errorMessage(saveError)}`);
		});
		throw e;
	}
	else require_logger.logger.info("[test] 本次仅有 skipTest 节点，不启动测速引擎");
	const freshByKey = /* @__PURE__ */ new Map();
	const at = Date.now();
	let offset = 0;
	let skippedTotal = 0;
	const snapshot = snapshotId(options);
	const snapshotDir = node_path.default.join(testedDir, ".snapshots", snapshot);
	const refs = /* @__PURE__ */ new Map();
	let committed = false;
	try {
		await (0, node_fs_promises.mkdir)(snapshotDir, { recursive: true });
		for (const input of stale) {
			throwIfAborted(options.signal);
			const rs = results.slice(offset, offset + input.normal.length);
			offset += input.normal.length;
			const normalRows = input.normal.map((proxy, i) => ({
				proxy,
				result: rs[i]
			}));
			const good = normalRows.filter((row) => row.result.ok).sort((a, b) => (a.result.latency ?? 1e400) - (b.result.latency ?? 1e400));
			const bypassRows = input.bypass.map((proxy) => ({
				proxy,
				result: {
					ok: true,
					bypassed: true,
					bypassReason: "provider skipTest"
				}
			}));
			skippedTotal += normalRows.filter((row) => row.result.skipped).length;
			const tested = normalRows.length;
			const bypassed = bypassRows.length;
			const ok = good.length + bypassed;
			const flat = flatTestedPaths(testedDir, input.key);
			const yamlPath = node_path.default.join(snapshotDir, flat.yaml);
			const reportPath = node_path.default.join(snapshotDir, flat.report);
			await writeFileAtomic(yamlPath, toYaml([...good.map((row) => row.proxy), ...input.bypass]));
			await writeFileAtomic(reportPath, JSON.stringify({
				config: {
					...configSnapshot,
					engine: runEngine,
					...mihomoBinary ? { mihomoBinary } : {}
				},
				engine: runEngine,
				testUrl: runEngine === "mihomo" ? t.url : void 0,
				timeoutMs: t.timeout,
				generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
				total: tested + bypassed,
				tested,
				bypassed,
				ok,
				failed: normalRows.filter((row) => !row.result.ok && !row.result.skipped).length,
				skipped: normalRows.filter((row) => row.result.skipped).length,
				results: [...normalRows, ...bypassRows].map(({ proxy, result }) => ({
					name: proxy.name,
					type: proxy.type,
					server: proxy.server,
					port: proxy.port,
					...result
				}))
			}, null, 2));
			refs.set(input.key, {
				yaml: node_path.default.relative(testedDir, yamlPath).split(node_path.default.sep).join("/"),
				report: node_path.default.relative(testedDir, reportPath).split(node_path.default.sep).join("/")
			});
			freshByKey.set(input.key, {
				total: tested + bypassed,
				ok,
				bypassed
			});
			cache.set(input.key, {
				at,
				requestedEngine,
				engine: runEngine,
				testUrl: t.url,
				timeoutMs: t.timeout,
				providerModesHash: input.providerModesHash,
				testHash,
				...input.fingerprint !== void 0 ? { fingerprint: input.fingerprint } : {},
				total: tested + bypassed,
				ok,
				bypassed
			});
			require_logger.logger.info(`[test] ${input.key}: 可用 ${ok}/${tested + bypassed}（测速 ${good.length}/${tested}，bypass ${bypassed}）`);
		}
		for (const input of inputs) {
			if (!cachedByKey.has(input.key)) continue;
			const flat = flatTestedPaths(testedDir, input.key);
			const yamlPath = node_path.default.join(snapshotDir, flat.yaml);
			const reportPath = node_path.default.join(snapshotDir, flat.report);
			await copyFileAtomic(node_path.default.join(testedDir, flat.yaml), yamlPath);
			await copyFileAtomic(node_path.default.join(testedDir, flat.report), reportPath);
			refs.set(input.key, {
				yaml: node_path.default.relative(testedDir, yamlPath).split(node_path.default.sep).join("/"),
				report: node_path.default.relative(testedDir, reportPath).split(node_path.default.sep).join("/")
			});
		}
		if (skippedTotal > 0) require_logger.logger.warn(`[test] ${skippedTotal} 个 UDP 协议节点（hysteria/tuic/wireguard）tcp 引擎无法测试，已不在 tested 文件中，详见 report。`);
		const files = inputs.map((input) => {
			const cached = cachedByKey.get(input.key);
			if (cached) {
				require_logger.logger.info(`[test] ${input.key}: 可用 ${cached.entry.ok}/${cached.entry.total}（缓存，${Math.round(cached.ageMs / 1e3)}s 前${cached.entry.bypassed > 0 ? `，bypass ${cached.entry.bypassed}` : ""}）`);
				return {
					key: input.key,
					total: cached.entry.total,
					ok: cached.entry.ok,
					bypassed: cached.entry.bypassed,
					path: node_path.default.join(testedDir, `${input.key}_tested.yaml`),
					reportPath: node_path.default.join(testedDir, `${input.key}_tested.report.json`),
					engine: cached.entry.engine,
					cached: true,
					cacheAgeMs: cached.ageMs
				};
			}
			const fresh = freshByKey.get(input.key);
			return {
				key: input.key,
				total: fresh.total,
				ok: fresh.ok,
				bypassed: fresh.bypassed,
				path: node_path.default.join(testedDir, `${input.key}_tested.yaml`),
				reportPath: node_path.default.join(testedDir, `${input.key}_tested.report.json`),
				engine: runEngine,
				cached: false
			};
		});
		throwIfAborted(options.signal);
		await writeManifest(testedDir, config, options, files, refs);
		committed = true;
		for (const [key, ref] of refs) {
			const flat = flatTestedPaths(testedDir, key);
			await copyFileAtomic(node_path.default.join(testedDir, ref.yaml), node_path.default.join(testedDir, flat.yaml));
			await copyFileAtomic(node_path.default.join(testedDir, ref.report), node_path.default.join(testedDir, flat.report));
		}
		await cleanupOrphanFiles(testedDir, keys);
		await cleanupSnapshots(testedDir, snapshot);
		const dirty = cleanupOrphanCache(cache, keys);
		await persistCacheIfNeeded(testedDir, cache, interval, interval > 0 || dirty);
		throwIfAborted(options.signal);
		return {
			engine: runEngine,
			files
		};
	} finally {
		if (!committed) await (0, node_fs_promises.rm)(snapshotDir, {
			recursive: true,
			force: true
		}).catch(() => void 0);
	}
}
// src/tester/coordinator.ts
const active = /* @__PURE__ */ new Map();
let nextEpoch = 1;
function statusFile(config) {
	return node_path.default.join(config.outputDir, ".test-status.json");
}
async function writeStatus(file, status) {
	try {
		await writeFileAtomic(file, `${JSON.stringify(status, null, 2)}\n`);
	} catch (e) {
		require_logger.logger.warn(`[test] 写入状态文件失败 ${file}: ${e instanceof Error ? e.message : String(e)}`);
	}
}
function isAbort(e) {
	return e instanceof Error && e.name === "AbortError" || e instanceof Error && /取消/.test(e.message);
}
function runKey(config, options) {
	return JSON.stringify({
		outputDir: config.outputDir,
		providersHash: providersHash(config.providers),
		testHash: testConfigHash(config),
		engine: options.engine ?? config.test.engine,
		force: Boolean(options.force)
	});
}
/**
* 同一来源的测速调度：
* - 相同指纹合并到同一个 Promise；
* - 不同指纹取消旧任务，运行最新任务；
* - 不同来源各自独立。
*/
async function runSourceTest(config, sourceId, options = {}) {
	const key = runKey(config, options);
	const existing = active.get(sourceId);
	if (existing?.key === key) {
		require_logger.logger.info(`[test] source=${sourceId} 合并到正在进行的测速`);
		return existing.promise;
	}
	if (existing) {
		require_logger.logger.info(`[test] source=${sourceId} 配置已变化，取消旧任务 epoch=${existing.epoch}`);
		const now = (/* @__PURE__ */ new Date()).toISOString();
		await writeStatus(existing.statusFile, {
			source: sourceId,
			epoch: existing.epoch,
			state: "canceled",
			startedAt: now,
			updatedAt: now,
			finishedAt: now,
			error: "被新的测速请求取消"
		});
		existing.controller.abort();
		existing.promise.catch(() => void 0);
	}
	const epoch = nextEpoch++;
	const controller = new AbortController();
	const file = statusFile(config);
	const startedAt = (/* @__PURE__ */ new Date()).toISOString();
	require_logger.logger.info(`[test] source=${sourceId} 启动 epoch=${epoch}`);
	let releaseStart;
	const promise = new Promise((resolve) => {
		releaseStart = resolve;
	}).then(() => testProxies(config, {
		...options,
		sourceId,
		signal: controller.signal,
		epoch
	})).then(async (summary) => {
		if (active.get(sourceId)?.epoch === epoch) {
			const now = (/* @__PURE__ */ new Date()).toISOString();
			await writeStatus(file, {
				source: sourceId,
				epoch,
				state: "succeeded",
				startedAt,
				updatedAt: now,
				finishedAt: now,
				files: summary.files.length
			});
		}
		return summary;
	}).catch(async (e) => {
		if (active.get(sourceId)?.epoch === epoch) {
			const now = (/* @__PURE__ */ new Date()).toISOString();
			await writeStatus(file, {
				source: sourceId,
				epoch,
				state: controller.signal.aborted || isAbort(e) ? "canceled" : "failed",
				startedAt,
				updatedAt: now,
				finishedAt: now,
				error: e instanceof Error ? e.message : String(e)
			});
		}
		throw e;
	}).finally(() => {
		if (active.get(sourceId)?.epoch === epoch) active.delete(sourceId);
	});
	active.set(sourceId, {
		key,
		epoch,
		statusFile: file,
		controller,
		promise
	});
	await writeStatus(file, {
		source: sourceId,
		epoch,
		state: "running",
		startedAt,
		updatedAt: startedAt
	});
	releaseStart();
	return promise;
}
async function cancelSourceTest(sourceId) {
	const current = active.get(sourceId);
	if (!current) return false;
	current.controller.abort();
	active.delete(sourceId);
	const now = (/* @__PURE__ */ new Date()).toISOString();
	await writeStatus(current.statusFile, {
		source: sourceId,
		epoch: current.epoch,
		state: "canceled",
		startedAt: now,
		updatedAt: now,
		finishedAt: now,
		error: "主动取消"
	});
	return true;
}
// src/pipeline.ts
var pipeline_exports = /* @__PURE__ */ require_github_proxy.__exportAll({ run: () => run });
const STAGES = [
	"download",
	"dedupe",
	"test"
];
function assertOneOf(name, v, allowed) {
	if (v !== void 0 && !allowed.includes(v)) throw new Error(`${name} 必须是 ${allowed.join(" | ")}，收到: ${v}`);
}
async function run(options) {
	assertOneOf("stage", options.stage, STAGES);
	assertOneOf("from", options.from, STAGES);
	assertOneOf("groupBy", options.groupBy, [
		"provider",
		"region",
		"type"
	]);
	assertOneOf("engine", options.engine, ["mihomo", "tcp"]);
	const resolved = await resolveProviderSource(await require_github_proxy.loadConfig(options.config), options.source ?? "custom");
	const effective = {
		...resolved.config,
		...options.groupBy ? { group: {
			...resolved.config.group,
			by: options.groupBy
		} } : {},
		...options.engine ? { test: {
			...resolved.config.test,
			engine: options.engine
		} } : {}
	};
	require_logger.logger.info(`[source] ${resolved.id}: ${effective.providers.length} 个 provider，输出 ${effective.outputDir}，下载 ${effective.downloadDir}`);
	const stages = options.stage ? [options.stage] : STAGES.slice(STAGES.indexOf(options.from ?? "download"));
	const summary = {
		source: resolved.id,
		resolvedSource: resolved
	};
	for (const stage of stages) if (stage === "download") summary.download = await downloadProviders(effective, { skipApiFailed: options.skipApiFailed });
	else if (stage === "dedupe") summary.dedupe = await dedupeProviders(effective);
	else summary.test = await runSourceTest(effective, resolved.id, {
		engine: options.engine,
		force: options.force
	});
	return summary;
}
Object.defineProperty(exports, "DEFAULT_SOURCE_ID", {
	enumerable: true,
	get: function() {
		return DEFAULT_SOURCE_ID;
	}
});
Object.defineProperty(exports, "STAGES", {
	enumerable: true,
	get: function() {
		return STAGES;
	}
});
Object.defineProperty(exports, "cancelSourceTest", {
	enumerable: true,
	get: function() {
		return cancelSourceTest;
	}
});
Object.defineProperty(exports, "dedupeKey", {
	enumerable: true,
	get: function() {
		return dedupeKey;
	}
});
Object.defineProperty(exports, "dedupeProviders", {
	enumerable: true,
	get: function() {
		return dedupeProviders;
	}
});
Object.defineProperty(exports, "dedupeProxies", {
	enumerable: true,
	get: function() {
		return dedupeProxies;
	}
});
Object.defineProperty(exports, "downloadProviders", {
	enumerable: true,
	get: function() {
		return downloadProviders;
	}
});
Object.defineProperty(exports, "groupProxies", {
	enumerable: true,
	get: function() {
		return groupProxies;
	}
});
Object.defineProperty(exports, "loadProvidersFile", {
	enumerable: true,
	get: function() {
		return loadProvidersFile;
	}
});
Object.defineProperty(exports, "pipeline_exports", {
	enumerable: true,
	get: function() {
		return pipeline_exports;
	}
});
Object.defineProperty(exports, "resolveProviderSource", {
	enumerable: true,
	get: function() {
		return resolveProviderSource;
	}
});
Object.defineProperty(exports, "run", {
	enumerable: true,
	get: function() {
		return run;
	}
});
Object.defineProperty(exports, "runSourceTest", {
	enumerable: true,
	get: function() {
		return runSourceTest;
	}
});
Object.defineProperty(exports, "testProxies", {
	enumerable: true,
	get: function() {
		return testProxies;
	}
});
