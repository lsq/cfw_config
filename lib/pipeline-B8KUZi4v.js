const require_load = require("./load-Bulx9O9a.js");
let node_fs_promises = require("node:fs/promises");
let node_path = require("node:path");
const require_test = require("./test-B8-NF6xQ.js");
const require_logger = require("./logger.js");
const require_converter = require("./converter.js");
const require_github_proxy = require("./github-proxy-CdKcrC0h.js");
const require_github = require("./github.js");
const require_fetch = require("./fetch.js");
const require_pool = require("./pool.js");
node_path = require_load.__toESM(node_path, 1);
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
// src/parser/share-links.ts
/**
* 分享链接（含整段 base64 订阅）→ Clash 节点。
* linkToClash 的入参是字符串数组，所以这里按行拆分；整段 base64 由它内部拼接、解码。
*/
function parseShareLinks(text) {
	if (require_test.looksLikeClashYaml(text)) return {
		proxies: require_test.parseClashYaml(text),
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
			proxies: require_test.parseClashYaml(result.data),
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
			const proxies = require_test.parseClashYaml(text);
			if (proxies.length > 0 || require_test.looksLikeClashYaml(text)) return {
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
// src/dedupe/stage.ts
/**
* Stage 2：读 download 目录里的文件 → 解析 → 全局去重 → 分组 → output/nodp/{key}_nodp.yaml
* 文件位置由 planDownloads 重新计算得到（和 Stage 1 一致），不靠文件名前缀匹配。
*/
async function dedupeProviders(config) {
	const plan = require_test.planDownloads(config.providers);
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
	await require_test.cleanFiles(dir, ["_nodp.yaml"]);
	const files = [];
	const meta = {};
	for (const [key, proxies] of groups) {
		const fileKey = require_test.sanitizeFileName(key);
		const file = node_path.default.join(dir, `${fileKey}_nodp.yaml`);
		await require_test.writeProxyFile(file, proxies);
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
	await require_test.writeNodpMeta(dir, meta);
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
	const plan = require_test.planDownloads(config.providers);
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
// src/tester/coordinator.ts
const active = /* @__PURE__ */ new Map();
let nextEpoch = 1;
function statusFile(config) {
	return node_path.default.join(config.outputDir, ".test-status.json");
}
async function writeStatus(file, status) {
	try {
		await require_test.writeFileAtomic(file, `${JSON.stringify(status, null, 2)}\n`);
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
		providersHash: require_test.providersHash(config.providers),
		testHash: require_test.testConfigHash(config),
		incremental: config.incremental,
		engine: options.engine ?? config.test.engine,
		concurrency: options.concurrency,
		timeout: options.timeout,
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
	}).then(() => require_test.runIncrementalTest({
		config,
		source: sourceId,
		engine: options.engine,
		concurrency: options.concurrency,
		timeout: options.timeout,
		force: options.force,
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
var pipeline_exports = /* @__PURE__ */ require_load.__exportAll({ run: () => run });
const STAGES = [
	"download",
	"dedupe",
	"test"
];
function assertOneOf(name, v, allowed) {
	if (v !== void 0 && !allowed.includes(v)) throw new Error(`${name} 必须是 ${allowed.join(" | ")}，收到: ${v}`);
}
function assertPositiveInt(name, value) {
	if (value !== void 0 && (!Number.isInteger(value) || value <= 0)) throw new Error(`${name} 必须是正整数，收到: ${value}`);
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
	assertPositiveInt("concurrency", options.concurrency);
	assertPositiveInt("timeout", options.timeout);
	const config = await require_load.loadConfig(options.config);
	const sourceId = options.source ?? "custom";
	const resolved = await require_test.resolveProviderSource(config, sourceId);
	const testOverrides = {};
	if (options.engine !== void 0) testOverrides.engine = options.engine;
	if (options.concurrency !== void 0) testOverrides.concurrency = options.concurrency;
	if (options.timeout !== void 0) testOverrides.timeout = options.timeout;
	const effective = {
		...resolved.config,
		...options.groupBy ? { group: {
			...resolved.config.group,
			by: options.groupBy
		} } : {},
		...Object.keys(testOverrides).length > 0 ? { test: {
			...resolved.config.test,
			...testOverrides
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
		concurrency: options.concurrency,
		timeout: options.timeout,
		force: options.force
	});
	return summary;
}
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
Object.defineProperty(exports, "parseProviderText", {
	enumerable: true,
	get: function() {
		return parseProviderText;
	}
});
Object.defineProperty(exports, "pipeline_exports", {
	enumerable: true,
	get: function() {
		return pipeline_exports;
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
