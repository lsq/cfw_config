Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_pipeline = require("./pipeline.js");
const require_load = require("./load.js");
const require_github_proxy = require("./github-proxy.js");
const require_test = require("./test.js");
let node_fs_promises = require("node:fs/promises");
let node_path = require("node:path");
const require_logger = require("./logger.js");
const require_single_flight = require("./single-flight.js");
let node_crypto = require("node:crypto");
const require_incremental = require("./incremental2.js");
node_path = require_load.__toESM(node_path, 1);
// src/tester/node-cache.ts
function stableValue(value) {
	if (value === void 0 || value === null) return "null";
	if (Array.isArray(value)) return `[${value.map((item) => stableValue(item)).join(",")}]`;
	if (typeof value === "object") {
		const record = value;
		return `{${Object.keys(record).filter((key) => record[key] !== void 0).sort().map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}
/** 节点身份与 Stage 2 去重一致：type | server | port | 认证字段 | ws path。 */
function nodeCacheKey(proxy) {
	return require_pipeline.dedupeKey(proxy);
}
/** 只包含会改变单节点测速结果的配置；并发数、分组方式、mihomo 路径变化不应丢弃节点缓存。 */
function nodeTestHash(test) {
	return (0, node_crypto.createHash)("sha256").update(stableValue({
		url: test.url,
		timeout: test.timeout
	})).digest("hex");
}
function nodeCacheAge(entry, opts) {
	if (opts.interval <= 0) return null;
	if (entry.engine !== opts.engine) return null;
	const ageMs = opts.now - entry.at;
	if (ageMs < 0 || ageMs >= opts.interval) return null;
	return ageMs;
}
function nodeResult(entry) {
	return {
		ok: entry.ok,
		...entry.latency !== void 0 ? { latency: entry.latency } : {},
		...entry.error !== void 0 ? { error: entry.error } : {},
		...entry.skipped !== void 0 ? { skipped: entry.skipped } : {}
	};
}
function nodeEntry(at, engine, result) {
	return {
		at,
		engine,
		ok: result.ok,
		...result.latency !== void 0 ? { latency: result.latency } : {},
		...result.error !== void 0 ? { error: result.error } : {},
		...result.skipped !== void 0 ? { skipped: result.skipped } : {}
	};
}
function isRecord$2(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isEngine$1(value) {
	return value === "mihomo" || value === "tcp";
}
function parseNodeTestCacheEntry(value) {
	if (!isRecord$2(value)) return null;
	const { at, engine, ok, latency, error, skipped } = value;
	if (typeof at !== "number" || !Number.isFinite(at) || !isEngine$1(engine) || typeof ok !== "boolean" || latency !== void 0 && (typeof latency !== "number" || !Number.isFinite(latency)) || error !== void 0 && typeof error !== "string" || skipped !== void 0 && typeof skipped !== "boolean") return null;
	return {
		at,
		engine,
		ok,
		...latency !== void 0 ? { latency } : {},
		...error !== void 0 ? { error } : {},
		...skipped !== void 0 ? { skipped } : {}
	};
}
// src/tester/cache.ts
const CACHE_VERSION = 4;
let tmpSequence = 0;
function testCacheFile(dir) {
	return node_path.default.join(dir, ".test-cache.json");
}
function fingerprintText(text) {
	return (0, node_crypto.createHash)("sha256").update(text).digest("hex");
}
function isRecord$1(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isEngine(value) {
	return value === "mihomo" || value === "tcp";
}
function parseEntry(value) {
	if (!isRecord$1(value)) return null;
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
		if (error.code === "ENOENT") return {
			files: /* @__PURE__ */ new Map(),
			nodes: /* @__PURE__ */ new Map()
		};
		throw error;
	}
	let data;
	try {
		data = JSON.parse(raw);
	} catch {
		throw new Error(`测速缓存不是合法 JSON: ${file}`);
	}
	if (!isRecord$1(data) || data.version !== CACHE_VERSION || !isRecord$1(data.files) || data.nodes !== void 0 && !isRecord$1(data.nodes) || data.nodeTestHash !== void 0 && typeof data.nodeTestHash !== "string") throw new Error(`测速缓存格式不受支持: ${file}`);
	const entries = /* @__PURE__ */ new Map();
	for (const [key, value] of Object.entries(data.files)) {
		const entry = parseEntry(value);
		if (entry) entries.set(key, entry);
	}
	const nodes = /* @__PURE__ */ new Map();
	for (const [key, value] of Object.entries(data.nodes ?? {})) {
		const entry = parseNodeTestCacheEntry(value);
		if (entry) nodes.set(key, entry);
	}
	return {
		files: entries,
		nodes,
		...typeof data.nodeTestHash === "string" ? { nodeTestHash: data.nodeTestHash } : {}
	};
}
async function saveTestCache(dir, cache) {
	const file = testCacheFile(dir);
	const data = {
		version: CACHE_VERSION,
		files: Object.fromEntries(cache.files),
		nodes: Object.fromEntries(cache.nodes),
		...cache.nodeTestHash !== void 0 ? { nodeTestHash: cache.nodeTestHash } : {}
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
	const names = await require_test.listFiles(nodpDir, "_nodp.yaml");
	const files = await Promise.all(names.map(async (name) => {
		const info = await (0, node_fs_promises.stat)(node_path.default.join(nodpDir, name));
		return {
			name,
			size: info.size,
			mtimeMs: info.mtimeMs
		};
	}));
	const meta = await (0, node_fs_promises.stat)(node_path.default.join(nodpDir, require_test.NODP_META_FILE)).catch(() => null);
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
		...requestedEngine === "mihomo" ? { mihomo: require_test.MIHOMO_TEST_CONFIG } : {}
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
	for (const suffix of ["_tested.yaml", "_tested.report.json"]) for (const name of await require_test.listFiles(testedDir, suffix)) {
		const key = name.slice(0, -suffix.length);
		if (!keys.has(key)) await (0, node_fs_promises.rm)(node_path.default.join(testedDir, name), { force: true });
	}
}
function cleanupOrphanCache(cache, fileKeys, nodeKeys) {
	let dirty = false;
	for (const key of [...cache.files.keys()]) if (!fileKeys.has(key)) {
		cache.files.delete(key);
		dirty = true;
	}
	for (const key of [...cache.nodes.keys()]) if (!nodeKeys.has(key)) {
		cache.nodes.delete(key);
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
	const text = await (0, node_fs_promises.readFile)(source, "utf8");
	await require_test.writeFileAtomic(dest, text);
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
			sha256: await require_test.hashFile(yamlPath),
			reportSha256: await require_test.hashFile(reportPath)
		};
	}));
	await require_test.writeTestedManifest(testedDir, {
		version: 1,
		source: options.sourceId ?? "custom",
		epoch: options.epoch ?? 0,
		generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		providersHash: require_test.providersHash(config.providers),
		testHash: require_test.testConfigHash(config),
		files: manifestFiles
	});
}
async function manifestMatches(testedDir, config, options, files) {
	const manifest = await require_test.readTestedManifest(testedDir).catch(() => null);
	if (!manifest) return false;
	if (manifest.source !== (options.sourceId ?? "custom")) return false;
	if (manifest.providersHash !== require_test.providersHash(config.providers)) return false;
	if (manifest.testHash !== require_test.testConfigHash(config)) return false;
	if (manifest.files.length !== files.length) return false;
	const expected = new Map(files.map((file) => [file.key, file]));
	for (const item of manifest.files) {
		const file = expected.get(item.key);
		if (!file || item.total !== file.total || item.ok !== file.ok) return false;
		if (item.bypassed !== file.bypassed || item.engine !== file.engine) return false;
		if (await require_test.hashFile(node_path.default.join(testedDir, item.yaml)).catch(() => null) !== item.sha256) return false;
		if (await require_test.hashFile(node_path.default.join(testedDir, item.report)).catch(() => null) !== item.reportSha256) return false;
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
	const names = await require_test.listFiles(nodpDir, "_nodp.yaml");
	const t = config.test;
	const requestedEngine = options.engine ?? t.engine;
	const tcpTest = options.tcpTest ?? require_test.testWithTcp;
	const interval = config.updateInterval;
	const useFingerprint = t.cacheFingerprint;
	const now = Date.now();
	const testHash = require_test.testConfigHash(config);
	const configSnapshot = testConfigSnapshot(requestedEngine, t, config.providers, interval, useFingerprint, Boolean(options.force));
	require_logger.logger.info(`[test] 配置: ${JSON.stringify(configSnapshot)}`);
	let cache = {
		files: /* @__PURE__ */ new Map(),
		nodes: /* @__PURE__ */ new Map()
	};
	const nodeHash = nodeTestHash(t);
	let nodesDirty = false;
	if (interval > 0) try {
		cache = await loadTestCache(testedDir);
	} catch (e) {
		require_logger.logger.warn(`[test] 读取测速缓存失败，忽略: ${errorMessage(e)}`);
		await (0, node_fs_promises.rm)(testCacheFile(testedDir), { force: true }).catch(() => void 0);
	}
	if (interval > 0 && cache.nodeTestHash !== nodeHash) {
		if (cache.nodes.size > 0) cache.nodes.clear();
		cache.nodeTestHash = nodeHash;
		nodesDirty = true;
	}
	let nodpMeta = {};
	try {
		nodpMeta = await require_test.readNodpMeta(nodpDir);
	} catch (e) {
		require_logger.logger.warn(`[test] 读取 nodp 元数据失败，按 normal 处理: ${errorMessage(e)}`);
	}
	const modeByProvider = new Map(config.providers.map((provider) => [provider.name, provider.mode]));
	if (Object.keys(nodpMeta).length === 0 && config.providers.some((provider) => provider.mode === "skipTest")) require_logger.logger.warn("[test] 缺少 nodp 元数据，无法识别 skipTest 来源；请先运行 dedupe，当前按 normal 处理。");
	const inputs = [];
	const currentNodeKeys = /* @__PURE__ */ new Set();
	for (const name of names) {
		const key = name.slice(0, -10);
		const text = await (0, node_fs_promises.readFile)(node_path.default.join(nodpDir, name), "utf8");
		const proxies = require_test.parseClashYaml(text);
		const providerByNode = nodpMeta[key];
		const normal = [];
		const bypass = [];
		let unused = 0;
		for (const proxy of proxies) {
			currentNodeKeys.add(nodeCacheKey(proxy));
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
			providerModesHash: providerModesHash(proxies, providerByNode, modeByProvider),
			fileExpired: false
		});
	}
	const keys = new Set(inputs.map((input) => input.key));
	if (inputs.length === 0) {
		require_logger.logger.warn(`[test] ${nodpDir} 下没有 *_nodp.yaml（先运行 dedupe？）`);
		throwIfAborted(options.signal);
		await writeManifest(testedDir, config, options, []);
		await cleanupOrphanFiles(testedDir, /* @__PURE__ */ new Set());
		const dirty = cleanupOrphanCache(cache, /* @__PURE__ */ new Set(), /* @__PURE__ */ new Set());
		await persistCacheIfNeeded(testedDir, cache, interval, dirty || nodesDirty);
		return {
			engine: requestedEngine,
			files: []
		};
	}
	const cachedByKey = /* @__PURE__ */ new Map();
	const stale = [];
	for (const input of inputs) {
		const entry = cache.files.get(input.key);
		let ageMs = null;
		let fileExpired = Boolean(entry) && interval > 0 && (now - entry.at < 0 || now - entry.at >= interval);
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
				if (!await fileExists(yamlPath) || !await fileExists(reportPath)) {
					ageMs = null;
					fileExpired = true;
				}
			}
			if (entry.requestedEngine !== requestedEngine) fileExpired = true;
		}
		if (entry && ageMs !== null) cachedByKey.set(input.key, {
			entry,
			ageMs
		});
		else {
			stale.push({
				...input,
				fileExpired
			});
			cache.files.delete(input.key);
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
		const dirty = cleanupOrphanCache(cache, keys, currentNodeKeys);
		await persistCacheIfNeeded(testedDir, cache, interval, dirty || nodesDirty);
		throwIfAborted(options.signal);
		return {
			engine: requestedEngine,
			files
		};
	}
	const staleNormalCount = stale.reduce((total, input) => total + input.normal.length, 0);
	const staleBypassed = stale.reduce((total, input) => total + input.bypass.length, 0);
	throwIfAborted(options.signal);
	let runEngine = requestedEngine;
	let mihomoBinary;
	if (staleNormalCount > 0 && runEngine === "mihomo") {
		const selected = require_test.resolveMihomoBinary(t, { deps: options.mihomoDeps });
		if (selected) {
			mihomoBinary = selected.binary;
			require_logger.logger.info(`[test] mihomo: ${selected.binary}（${selected.source}）`);
		} else {
			require_logger.logger.warn("[test] 未找到可用的 mihomo（mihomoPaths / mihomoPath / PATH 均不可用），降级为 TCP 探测：只能判断端口是否连得通，不代表代理可用。");
			runEngine = "tcp";
		}
	}
	const nodeCacheAllowed = interval > 0 && !options.force;
	const cachedNodeResults = /* @__PURE__ */ new Map();
	const pendingNodes = /* @__PURE__ */ new Map();
	let nodeCacheHits = 0;
	if (nodeCacheAllowed) {
		for (const input of stale) {
			if (input.fileExpired) continue;
			for (const proxy of input.normal) {
				const key = nodeCacheKey(proxy);
				const entry = cache.nodes.get(key);
				if (entry && nodeCacheAge(entry, {
					now,
					interval,
					engine: runEngine
				}) !== null) {
					cachedNodeResults.set(key, nodeResult(entry));
					nodeCacheHits++;
				} else pendingNodes.set(key, proxy);
			}
		}
		for (const input of stale) {
			if (!input.fileExpired) continue;
			for (const proxy of input.normal) pendingNodes.set(nodeCacheKey(proxy), proxy);
		}
	} else for (const input of stale) for (const proxy of input.normal) pendingNodes.set(nodeCacheKey(proxy), proxy);
	const pendingList = [...pendingNodes.values()];
	require_logger.logger.info(`[test] engine=${runEngine}，文件缓存命中 ${cachedByKey.size} 个文件，需测速 ${stale.length} 个文件 / ${staleNormalCount} 个节点（节点缓存命中 ${nodeCacheHits}，实际测速 ${pendingList.length}），bypass ${staleBypassed} 个节点`);
	let results = [];
	if (pendingList.length > 0) try {
		if (runEngine === "mihomo") try {
			results = await require_test.testWithMihomo(pendingList, {
				...t,
				mihomoPath: mihomoBinary,
				signal: options.signal
			}, options.mihomoDeps);
		} catch (e) {
			if (options.signal?.aborted || e instanceof Error && e.name === "AbortError") throw e;
			require_logger.logger.warn(`[test] mihomo 测试失败，降级为 TCP 探测: ${errorMessage(e)}`);
			runEngine = "tcp";
			results = await tcpTest(pendingList, {
				...t,
				signal: options.signal
			});
		}
		else results = await tcpTest(pendingList, {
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
	else if (staleNormalCount > 0) require_logger.logger.info("[test] 全部节点命中节点级缓存，不启动测速引擎");
	else require_logger.logger.info("[test] 本次仅有 skipTest 节点，不启动测速引擎");
	const freshNodeResults = /* @__PURE__ */ new Map();
	[...pendingNodes.keys()].forEach((key, index) => {
		freshNodeResults.set(key, results[index]);
	});
	const freshByKey = /* @__PURE__ */ new Map();
	const at = Date.now();
	let skippedTotal = 0;
	const snapshot = snapshotId(options);
	const snapshotDir = node_path.default.join(testedDir, ".snapshots", snapshot);
	const refs = /* @__PURE__ */ new Map();
	let committed = false;
	try {
		await (0, node_fs_promises.mkdir)(snapshotDir, { recursive: true });
		for (const input of stale) {
			throwIfAborted(options.signal);
			const normalRows = input.normal.map((proxy) => {
				const key = nodeCacheKey(proxy);
				const result = freshNodeResults.get(key) ?? cachedNodeResults.get(key);
				if (!result) throw new Error(`缺少节点测速结果: ${proxy.name}`);
				return {
					proxy,
					result
				};
			});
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
			await require_test.writeFileAtomic(yamlPath, require_test.toYaml([...good.map((row) => row.proxy), ...input.bypass]));
			await require_test.writeFileAtomic(reportPath, JSON.stringify({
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
			cache.files.set(input.key, {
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
		for (const [key, result] of freshNodeResults) cache.nodes.set(key, nodeEntry(at, runEngine, result));
		if (freshNodeResults.size > 0) nodesDirty = true;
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
		const dirty = cleanupOrphanCache(cache, keys, currentNodeKeys);
		await persistCacheIfNeeded(testedDir, cache, interval, interval > 0 || dirty || nodesDirty);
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
// src/stats/source.ts
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finiteNumber(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function exitCode(error) {
	return isRecord(error) && typeof error.code === "string" ? error.code : void 0;
}
/** 读取所有下载文件并解析节点；某个文件失败只记录 warning，不中断。 */
async function readRawProviders(downloadDir, providers, warnings) {
	const byProvider = new Map(providers.map((provider) => [provider.name, []]));
	const complete = new Set(providers.map((provider) => provider.name));
	for (const item of require_test.planDownloads(providers)) {
		const file = node_path.default.join(downloadDir, item.fileName);
		let text;
		try {
			text = await (0, node_fs_promises.readFile)(file, "utf8");
		} catch (error) {
			complete.delete(item.provider);
			warnings.push(`缺少下载文件 ${file}（provider=${item.provider}）：${exitCode(error) ?? error.message}`);
			continue;
		}
		try {
			const parsed = require_pipeline.parseProviderText(item.type, text);
			byProvider.get(item.provider)?.push(...parsed.proxies);
			if (parsed.skipped > 0) warnings.push(`${file}: 跳过 ${parsed.skipped} 行不支持的分享链接`);
		} catch (error) {
			complete.delete(item.provider);
			warnings.push(`解析下载文件失败 ${file}（provider=${item.provider}）：${error.message}`);
		}
	}
	return {
		byProvider,
		complete
	};
}
/** 读取 nodp 及其 meta，按 provider 归档去重后的节点。 */
async function readNodpProviders(nodpDir, providers, warnings) {
	const byProvider = new Map(providers.map((provider) => [provider.name, []]));
	const providerByFileKey = new Map(providers.map((provider) => [require_test.sanitizeFileName(provider.name), provider.name]));
	const read = await require_test.readNodpDir(nodpDir);
	if (read.files === 0) {
		warnings.push(`没有找到 *_nodp.yaml：${nodpDir}（先运行 dedupe？）`);
		return byProvider;
	}
	let meta = {};
	try {
		meta = await require_test.readNodpMeta(nodpDir);
	} catch (error) {
		warnings.push(error.message);
	}
	const seen = /* @__PURE__ */ new Set();
	for (const entry of read.entries) for (const proxy of entry.proxies) {
		const provider = meta[entry.key]?.[proxy.name] ?? providerByFileKey.get(entry.key) ?? entry.key;
		let list = byProvider.get(provider);
		if (!list) {
			list = [];
			byProvider.set(provider, list);
		}
		const fp = require_test.fingerprint(proxy);
		const dedupe = `${provider}\u0000${fp}`;
		if (seen.has(dedupe)) continue;
		seen.add(dedupe);
		list.push({
			fp,
			proxy
		});
	}
	return byProvider;
}
/** 读取 tested 快照中的全部 report，按 fingerprint 建索引。 */
async function readTestedIndex(testedDir, warnings) {
	const byFp = /* @__PURE__ */ new Map();
	const byName = /* @__PURE__ */ new Map();
	let names;
	try {
		names = (await (0, node_fs_promises.readdir)(testedDir)).filter((name) => name.endsWith("_tested.report.json")).sort();
	} catch (error) {
		if (exitCode(error) !== "ENOENT") warnings.push(`无法读取 tested 目录 ${testedDir}: ${error.message}`);
		return {
			byFp,
			byName,
			reports: 0
		};
	}
	for (const name of names) {
		const file = node_path.default.join(testedDir, name);
		let data;
		try {
			data = JSON.parse(await (0, node_fs_promises.readFile)(file, "utf8"));
		} catch (error) {
			warnings.push(`无法读取 tested report ${file}: ${error.message}`);
			continue;
		}
		const results = isRecord(data) && Array.isArray(data.results) ? data.results : [];
		for (const item of results) {
			if (!isRecord(item)) continue;
			const row = item;
			if (typeof row.name !== "string") continue;
			const fp = typeof row.fp === "string" ? row.fp : void 0;
			if (fp) {
				const previous = byFp.get(fp);
				if (!previous || row.ok === true && previous.ok !== true) byFp.set(fp, row);
			}
			byName.set(row.name, row);
		}
	}
	if (names.length === 0) warnings.push(`没有找到 *_tested.report.json：${testedDir}（先运行 test？）`);
	return {
		byFp,
		byName,
		reports: names.length
	};
}
function rowForNode(node, tested) {
	return tested.byFp.get(node.fp) ?? tested.byName.get(node.proxy.name);
}
function statusForRow(row) {
	if (!row) return "untested";
	if (row.bypassed === true || row.mode === "skipTest") return "bypassed";
	if (row.skipped === true) return "skipped";
	return row.ok === true ? "ok" : "failed";
}
function stateNumbers(row) {
	const state = row?.state;
	const testCount = finiteNumber(state?.testCnt) ?? 0;
	const okCount = finiteNumber(state?.okCnt) ?? 0;
	return {
		testCount,
		okCount,
		failStreak: finiteNumber(state?.failStreak) ?? 0,
		stability: testCount > 0 ? okCount / testCount : null
	};
}
function latencyForRow(row) {
	return finiteNumber(row?.latency) ?? finiteNumber(row?.state?.delayEwma);
}
function countProvider(provider, rawByProvider, rawComplete, nodpByProvider, tested, uniqueKeys) {
	const rawProxies = rawByProvider.get(provider.name) ?? [];
	const ownKeys = new Set(rawProxies.map((proxy) => require_pipeline.dedupeKey(proxy)));
	const complete = rawComplete.has(provider.name);
	const records = nodpByProvider.get(provider.name) ?? [];
	let testedCount = 0;
	let passed = 0;
	let failed = 0;
	let skipped = 0;
	let bypassed = 0;
	let untested = 0;
	for (const record of records) switch (statusForRow(rowForNode(record, tested))) {
		case "ok":
			testedCount += 1;
			passed += 1;
			break;
		case "failed":
			testedCount += 1;
			failed += 1;
			break;
		case "skipped":
			testedCount += 1;
			skipped += 1;
			break;
		case "bypassed":
			bypassed += 1;
			break;
		case "untested": untested += 1;
	}
	const onlyInProvider = uniqueKeys ? [...ownKeys].filter((key) => uniqueKeys.has(key)).length : null;
	return {
		name: provider.name,
		mode: provider.mode,
		raw: rawProxies.length,
		sourceUnique: complete ? ownKeys.size : null,
		deduped: records.length,
		onlyInProvider,
		tested: testedCount,
		passed,
		failed,
		skipped,
		bypassed,
		untested,
		passRate: testedCount > 0 ? passed / testedCount : null,
		coverage: records.length > 0 ? testedCount / records.length : null
	};
}
function sumNullable(values, exact) {
	return exact ? values.reduce((sum, value) => sum + (value ?? 0), 0) : null;
}
function totalsOf(providers, rawComplete) {
	let raw = 0;
	let deduped = 0;
	let tested = 0;
	let passed = 0;
	let failed = 0;
	let skipped = 0;
	let bypassed = 0;
	let untested = 0;
	for (const provider of providers) {
		raw += provider.raw;
		deduped += provider.deduped;
		tested += provider.tested;
		passed += provider.passed;
		failed += provider.failed;
		skipped += provider.skipped;
		bypassed += provider.bypassed;
		untested += provider.untested;
	}
	return {
		raw,
		sourceUnique: sumNullable(providers.map((provider) => provider.sourceUnique), rawComplete),
		deduped,
		onlyInProvider: sumNullable(providers.map((provider) => provider.onlyInProvider), rawComplete),
		tested,
		passed,
		failed,
		skipped,
		bypassed,
		untested,
		passRate: tested > 0 ? passed / tested : null,
		coverage: deduped > 0 ? tested / deduped : null
	};
}
function buildDetail(provider, records, tested, limit) {
	const statusOrder = {
		ok: 0,
		bypassed: 1,
		failed: 2,
		skipped: 3,
		untested: 4
	};
	const nodes = records.map((record) => {
		const row = rowForNode(record, tested);
		const status = statusForRow(row);
		const numbers = stateNumbers(row);
		return {
			name: String(record.proxy.name ?? ""),
			type: String(record.proxy.type ?? ""),
			server: String(record.proxy.server ?? ""),
			port: Number(record.proxy.port ?? 0),
			status,
			latencyMs: latencyForRow(row),
			stability: numbers.stability,
			testCount: numbers.testCount,
			okCount: numbers.okCount,
			failStreak: numbers.failStreak,
			...row?.state?.lastError ? { lastError: String(row.state.lastError) } : {}
		};
	}).sort((a, b) => {
		const byStatus = statusOrder[a.status] - statusOrder[b.status];
		if (byStatus !== 0) return byStatus;
		const aLatency = a.latencyMs ?? Number.POSITIVE_INFINITY;
		const bLatency = b.latencyMs ?? Number.POSITIVE_INFINITY;
		if (aLatency !== bLatency) return aLatency - bLatency;
		return a.name.localeCompare(b.name);
	});
	const shown = limit > 0 ? nodes.slice(0, limit) : nodes;
	return {
		provider,
		total: nodes.length,
		shown: shown.length,
		truncated: shown.length < nodes.length,
		nodes: shown
	};
}
async function collectSourceStats(options) {
	const resolved = await require_test.resolveProviderSource(options.config, options.source);
	const providers = resolved.providers;
	const warnings = [];
	const nodpDir = node_path.default.join(resolved.config.outputDir, "nodp");
	const testedDir = node_path.default.join(resolved.config.outputDir, "tested");
	const raw = await readRawProviders(resolved.config.downloadDir, providers, warnings);
	const nodp = await readNodpProviders(nodpDir, providers, warnings);
	const tested = await readTestedIndex(testedDir, warnings);
	const providersByKey = /* @__PURE__ */ new Map();
	for (const [provider, proxies] of raw.byProvider) for (const proxy of proxies) {
		const key = require_pipeline.dedupeKey(proxy);
		const owners = providersByKey.get(key) ?? /* @__PURE__ */ new Set();
		owners.add(provider);
		providersByKey.set(key, owners);
	}
	const onlyKeys = new Set([...providersByKey].filter(([, owners]) => owners.size === 1).map(([key]) => key));
	const rawComplete = providers.every((provider) => raw.complete.has(provider.name));
	const uniqueKeys = rawComplete ? onlyKeys : null;
	const providerStats = providers.map((provider) => countProvider(provider, raw.byProvider, raw.complete, nodp, tested, uniqueKeys));
	const report = {
		version: 1,
		generatedAt: (options.now ?? /* @__PURE__ */ new Date()).toISOString(),
		source: resolved.id,
		configFile: options.configFile ?? null,
		paths: {
			downloadDir: resolved.config.downloadDir,
			nodpDir,
			testedDir
		},
		rawComplete,
		totals: totalsOf(providerStats, rawComplete),
		providers: providerStats,
		warnings
	};
	if (options.provider) {
		const selected = providerStats.find((provider) => provider.name === options.provider);
		if (!selected) throw new Error(`provider 不存在: ${options.provider}；可选: ${providers.map((provider) => provider.name).join(", ")}`);
		report.detail = buildDetail(selected.name, nodp.get(selected.name) ?? [], tested, options.detailLimit ?? 100);
	}
	return report;
}
function formatInteger(value) {
	return value === null ? "-" : String(value);
}
function formatPercent(value) {
	return value === null ? "-" : `${(value * 100).toFixed(1)}%`;
}
function formatLatency(value) {
	return value === null ? "-" : `${Math.round(value)} ms`;
}
function formatStability(node) {
	if (node.stability === null) return "-";
	return `${(node.stability * 100).toFixed(1)}% (${node.okCount}/${node.testCount})`;
}
function cell(value) {
	return String(value ?? "-").replaceAll("|", "\\|");
}
const STATUS_LABELS = {
	ok: "通过",
	failed: "失败",
	skipped: "跳过",
	bypassed: "bypass",
	untested: "未测"
};
function renderSourceStatsMarkdown(report) {
	const lines = [];
	lines.push(`# ${report.source} 节点源统计`);
	lines.push("");
	lines.push(`- 生成时间：${report.generatedAt}`);
	if (report.configFile) lines.push(`- 配置：${report.configFile}`);
	lines.push(`- 下载目录：${report.paths.downloadDir}`);
	lines.push(`- nodp 目录：${report.paths.nodpDir}`);
	lines.push(`- tested 目录：${report.paths.testedDir}`);
	lines.push(`- 下载解析：${report.rawComplete ? "完整" : "不完整（缺少或解析失败的文件见 warnings）"}`);
	lines.push("");
	lines.push("## 统计口径");
	lines.push("");
	lines.push("- 解析：下载文件解析出的原始节点数，未去重。");
	lines.push("- 源内去重：同一 provider 内按去重 key 去重后的节点数。");
	lines.push("- 去重后：全局去重后实际归到该 provider 的节点数（来自 nodp 产物）。");
	lines.push("- 独有：该去重 key 只出现在这一个 provider；下载不完整时显示 `-`。");
	lines.push("- 已测：tested report 中有记录的节点，不含 skipTest bypass。");
	lines.push("- 通过率 = 通过 / 已测；覆盖 = 已测 / 去重后。");
	lines.push("");
	lines.push("## Provider 统计");
	lines.push("");
	lines.push("| Provider | Mode | 解析 | 源内去重 | 去重后 | 独有 | 已测 | 通过 | 通过率 | 覆盖 |");
	lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|");
	for (const provider of report.providers) lines.push(`| ${cell(provider.name)} | ${provider.mode} | ${provider.raw} | ${formatInteger(provider.sourceUnique)} | ${provider.deduped} | ${formatInteger(provider.onlyInProvider)} | ${provider.tested} | ${provider.passed} | ${formatPercent(provider.passRate)} | ${formatPercent(provider.coverage)} |`);
	const totals = report.totals;
	lines.push(`| **合计** | | ${totals.raw} | ${formatInteger(totals.sourceUnique)} | ${totals.deduped} | ${formatInteger(totals.onlyInProvider)} | ${totals.tested} | ${totals.passed} | ${formatPercent(totals.passRate)} | ${formatPercent(totals.coverage)} |`);
	lines.push("");
	if (report.detail) {
		const detail = report.detail;
		lines.push(`## ${detail.provider} 节点明细（${detail.shown}/${detail.total}）`);
		lines.push("");
		if (detail.nodes.length === 0) lines.push("> 该 provider 在 nodp 中没有节点。");
		else {
			lines.push("| # | 节点名称 | 协议 | 延迟 | 稳定性 | 状态 | 连败 | 最近错误 |");
			lines.push("|---:|---|---|---:|---|---|---:|---|");
			detail.nodes.forEach((node, index) => {
				lines.push(`| ${index + 1} | ${cell(node.name)} | ${cell(node.type)} | ${formatLatency(node.latencyMs)} | ${formatStability(node)} | ${STATUS_LABELS[node.status]} | ${node.failStreak} | ${cell(node.lastError ?? "")} |`);
			});
			lines.push("");
			if (detail.truncated) lines.push(`> 仅显示前 ${detail.shown} 个节点；使用 --all 查看全部 ${detail.total} 个。`);
		}
		lines.push("");
	}
	if (report.warnings.length > 0) {
		lines.push("## Warnings");
		lines.push("");
		for (const warning of report.warnings) lines.push(`- ${warning}`);
		lines.push("");
	}
	return `${lines.join("\n")}\n`;
}
exports.DEFAULT_SCORE_PROFILE = require_test.DEFAULT_SCORE_PROFILE;
exports.DEFAULT_SOURCE_ID = require_test.DEFAULT_SOURCE_ID;
exports.JsonNodeStore = require_test.JsonNodeStore;
exports.MemoryNodeStore = require_incremental.MemoryNodeStore;
exports.SCORE_VERSION = require_test.SCORE_VERSION;
exports.STAGES = require_pipeline.STAGES;
exports.StoreLockTimeoutError = require_test.StoreLockTimeoutError;
exports.canaryVerdict = require_test.canaryVerdict;
exports.cancelSourceTest = require_pipeline.cancelSourceTest;
exports.classify = require_test.classify;
exports.collectSourceStats = collectSourceStats;
exports.dedupeKey = require_pipeline.dedupeKey;
exports.dedupeProviders = require_pipeline.dedupeProviders;
exports.dedupeProxies = require_pipeline.dedupeProxies;
exports.downloadProviders = require_pipeline.downloadProviders;
exports.ewma = require_test.ewma;
exports.exportAvailable = require_test.exportAvailable;
exports.fingerprint = require_test.fingerprint;
exports.getRankedGithubProxies = require_github_proxy.getRankedGithubProxies;
exports.groupProxies = require_pipeline.groupProxies;
exports.latencyConfidence = require_test.latencyConfidence;
exports.loadConfig = require_load.loadConfig;
exports.loadGithubProxyConfig = require_load.loadGithubProxyConfig;
exports.loadProvidersFile = require_test.loadProvidersFile;
exports.looksLikeClashYaml = require_test.looksLikeClashYaml;
exports.nextInterval = require_test.nextInterval;
exports.nextTestAt = require_test.nextTestAt;
exports.parseClashYaml = require_test.parseClashYaml;
exports.parseClashYamlReport = require_test.parseClashYamlReport;
exports.parseProviderText = require_pipeline.parseProviderText;
exports.pickCanaries = require_test.pickCanaries;
exports.planDownloads = require_test.planDownloads;
exports.renderSourceStatsMarkdown = renderSourceStatsMarkdown;
exports.resolveProviderSource = require_test.resolveProviderSource;
exports.run = require_pipeline.run;
exports.runIncremental = require_test.runIncremental;
exports.runIncrementalTest = require_test.runIncrementalTest;
exports.runSourceTest = require_pipeline.runSourceTest;
exports.scoreNode = require_test.scoreNode;
exports.selectDue = require_test.selectDue;
exports.successRate = require_test.successRate;
exports.testProxies = testProxies;
