const require_load = require("./load.js");
const require_github = require("./github.js");
const require_proxy_compat = require("./proxy-compat.js");
const require_logger = require("./logger.js");
const require_fetch = require("./fetch.js");
const require_pool = require("./pool.js");
let node_fs_promises = require("node:fs/promises");
let node_path = require("node:path");
let js_yaml = require("js-yaml");
let node_crypto = require("node:crypto");
let node_url = require("node:url");
let node_child_process = require("node:child_process");
let node_net = require("node:net");
let node_os = require("node:os");
node_path = require_load.__toESM(node_path, 1);
node_net = require_load.__toESM(node_net, 1);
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
/** 与 parseClashYaml 相同，但额外返回被丢弃节点的明细，供调试脚本使用。 */
function parseClashYamlReport(text) {
	const list = collectProxyList((0, js_yaml.load)(text, { json: true })).filter(isProxyLike);
	const proxies = [];
	const invalid = [];
	for (const p of list) {
		const proxy = { ...p };
		proxy.name = proxy.name != null ? String(proxy.name) : `${proxy.type}-${proxy.server}:${proxy.port}`;
		proxy.server = String(proxy.server);
		proxy.port = Number(proxy.port);
		const prepared = require_proxy_compat.prepareProxyForClash(proxy);
		if (prepared.errors.length > 0) {
			invalid.push({
				name: proxy.name,
				type: proxy.type,
				errors: prepared.errors
			});
			continue;
		}
		proxies.push(prepared.proxy);
	}
	return {
		total: list.length,
		proxies,
		invalid
	};
}
/**
* 解析 Clash YAML，取 `proxies`（兼容旧版 `Proxy`、proxy-provider 的 `payload`、根为数组）。
* 用 json:true 让重复 key 后者覆盖，而不是整个文件解析失败——订阅文件里常见。
*/
function parseClashYaml(text) {
	const report = parseClashYamlReport(text);
	if (report.invalid.length > 0) {
		const examples = report.invalid.slice(0, 3).map((item) => `${item.name} (${item.type}: ${item.errors.join(", ")})`);
		require_logger.logger.warn(`[parse] 跳过 ${report.invalid.length} 个缺少必填字段的节点: ` + examples.join("; ") + (report.invalid.length > 3 ? " ..." : ""));
	}
	return report.proxies;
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
// src/sources/index.ts
const DEFAULT_SOURCE_ID = "custom";
const implicitCustom = () => ({
	type: "config",
	useTested: false,
	testBeforeGenerate: false
});
function formatZodError(error, file, title = "providers 文件校验失败") {
	return `${title} ${file}\n${error.issues.map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`).join("\n")}`;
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
		return require_load.ProviderListSchema.parse(raw);
	} catch (e) {
		if (e.issues) throw new Error(formatZodError(e, file));
		throw e;
	}
}
async function moduleProviders(setting, sourceId, deps) {
	if (!setting.module) throw new Error(`source ${sourceId} 未配置 module`);
	if (!setting.export) throw new Error(`source ${sourceId} 未配置 export`);
	const moduleFile = node_path.default.resolve(setting.module);
	let imported;
	try {
		imported = deps.importModule ? await deps.importModule(moduleFile) : await import((0, node_url.pathToFileURL)(moduleFile).href);
	} catch (error) {
		throw new Error(`source ${sourceId} 无法加载模块 ${moduleFile}: ${error.message}`);
	}
	const generator = imported[setting.export];
	if (typeof generator !== "function") throw new Error(`source ${sourceId} 模块 ${moduleFile} 未导出函数: ${setting.export}`);
	let generated;
	try {
		generated = await generator();
	} catch (error) {
		throw new Error(`source ${sourceId} 模块 ${setting.export}() 执行失败: ${error.message}`);
	}
	try {
		return require_load.ProviderListSchema.parse(generated);
	} catch (error) {
		if (error.issues) throw new Error(formatZodError(error, `${moduleFile}#${setting.export}()`, "providers 生成结果校验失败"));
		throw error;
	}
}
async function resolveProviderSource(config, id = DEFAULT_SOURCE_ID, deps = {}) {
	const sourceId = validateSourceId(id);
	const setting = sourceSetting(config, sourceId);
	let providers;
	if (setting.type === "config") providers = config.providers;
	else if (setting.type === "module") providers = await moduleProviders(setting, sourceId, deps);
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
// src/tester/mihomo.ts
const START_TIMEOUT = 15e3;
/** mihomo 因个别节点配置非法而启动失败时，最多剔除多少次后重试 */
const MAX_INVALID_RETRIES = 50;
const DELAY_GROUP_NAME = "__latency_test__";
/** 临时测速配置中除 controller 和 proxies 外的固定项。 */
const MIHOMO_TEST_CONFIG = {
	"allow-lan": false,
	mode: "rule",
	"log-level": "error",
	"find-process-mode": "off",
	"tcp-concurrent": true,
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
const sleep$1 = (ms) => new Promise((r) => setTimeout(r, ms));
function createTimeoutSignal(timeoutMs, parent) {
	const controller = new AbortController();
	const timer = setTimeout(() => {
		controller.abort(/* @__PURE__ */ new Error("timeout"));
	}, timeoutMs);
	const onAbort = () => controller.abort(parent?.reason);
	if (parent?.aborted) onAbort();
	else parent?.addEventListener("abort", onAbort, { once: true });
	return {
		signal: controller.signal,
		dispose: () => {
			clearTimeout(timer);
			parent?.removeEventListener("abort", onAbort);
		}
	};
}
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
					const timeout = createTimeoutSignal(1e3);
					if ((await fetchImpl(`http://127.0.0.1:${port}/version`, {
						headers: { authorization: `Bearer ${secret}` },
						signal: timeout.signal
					}).finally(timeout.dispose)).ok) return finish({
						ok: true,
						child
					});
				} catch {}
				await sleep$1(pollMs);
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
	await Promise.race([exited, sleep$1(3e3)]);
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
		i,
		n: i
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
			active = active.map((entry, n) => ({
				...entry,
				n
			}));
			const cfg = {
				"external-controller": `127.0.0.1:${port}`,
				secret,
				...MIHOMO_TEST_CONFIG,
				...opts.testConfig?.logLevel ? { "log-level": opts.testConfig.logLevel } : {},
				...opts.testConfig?.unifiedDelay !== void 0 ? { "unified-delay": opts.testConfig.unifiedDelay } : {},
				...opts.testConfig?.dns ? { dns: opts.testConfig.dns } : {},
				proxies: active.map(({ p }, n) => ({
					...require_proxy_compat.normalizeProxyForClash(p),
					name: `p${n}`
				})),
				rules: ["MATCH,DIRECT"],
				...opts.testConfig?.groupDelay ? { "proxy-groups": [{
					name: DELAY_GROUP_NAME,
					type: "url-test",
					proxies: active.map((_entry, n) => `p${n}`),
					url: opts.url,
					interval: 3600,
					timeout: opts.timeout,
					lazy: true
				}] } : {}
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
		const query = new URLSearchParams({
			url: opts.url,
			timeout: String(opts.timeout)
		});
		const runProxyDelay = async (items = active) => {
			await require_pool.pool(items, opts.concurrency, async ({ i, n }) => {
				const timeout = createTimeoutSignal(opts.timeout + 3e3, opts.signal);
				try {
					const res = await fetchImpl(`http://127.0.0.1:${port}/proxies/p${n}/delay?${query}`, {
						headers: auth,
						signal: timeout.signal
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
				} finally {
					timeout.dispose();
				}
			});
		};
		const runGroupDelay = async () => {
			const timeout = createTimeoutSignal(opts.testConfig?.groupDelayTimeoutMs ?? Math.max(3e4, opts.timeout * 3), opts.signal);
			const res = await fetchImpl(`http://127.0.0.1:${port}/group/${encodeURIComponent(DELAY_GROUP_NAME)}/delay?${query}`, {
				headers: auth,
				signal: timeout.signal
			}).finally(timeout.dispose);
			const text = await res.text();
			let body = null;
			try {
				const parsed = JSON.parse(text);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed;
			} catch {}
			if (!res.ok) {
				const message = typeof body?.message === "string" ? body.message : text.trim() || `group delay HTTP ${res.status}`;
				if (/all proxies (?:timeout|failed)/i.test(message)) {
					active.forEach(({ i }) => {
						results[i] = {
							ok: false,
							error: message
						};
					});
					if (opts.testConfig?.groupDelayFallback !== false) {
						require_logger.logger.debug(`[test] group delay 全部超时，逐节点确认 ${active.length} 个节点`);
						await runProxyDelay(active);
					}
					return;
				}
				throw new Error(message);
			}
			if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("group delay 返回格式非法");
			const failed = [];
			active.forEach((entry, n) => {
				const { i } = entry;
				const value = body[`p${n}`];
				if (typeof value === "number" && value > 0) {
					results[i] = {
						ok: true,
						latency: value
					};
					return;
				}
				if (value && typeof value === "object" && typeof value.delay === "number" && value.delay > 0) {
					results[i] = {
						ok: true,
						latency: value.delay
					};
					return;
				}
				const message = value && typeof value === "object" && typeof value.message === "string" ? value.message : "group delay 未返回结果";
				results[i] = {
					ok: false,
					error: message
				};
				failed.push(entry);
			});
			if (failed.length > 0 && opts.testConfig?.groupDelayFallback !== false) {
				require_logger.logger.debug(`[test] group delay 失败/缺失 ${failed.length} 个节点，逐节点确认`);
				await runProxyDelay(failed);
			}
		};
		if (opts.testConfig?.groupDelay) try {
			await runGroupDelay();
		} catch (error) {
			if (opts.signal?.aborted) {
				const aborted = /* @__PURE__ */ new Error("测速任务已取消");
				aborted.name = "AbortError";
				throw aborted;
			}
			require_logger.logger.warn(`[test] group delay 失败，回退逐节点测速: ${error.message}`);
			await runProxyDelay();
		}
		else await runProxyDelay();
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
const UDP_TYPES$1 = /* @__PURE__ */ new Set([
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
		if (UDP_TYPES$1.has(String(p.type).toLowerCase())) return {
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
// src/incremental/scheduler/interval.ts
const HOUR_SECONDS = 3600;
function successRate(state) {
	return state.testCnt > 0 ? state.okCnt / state.testCnt : 0;
}
/**
* 复测间隔（秒）。failStreak 越高退避越久，HOT 节点 1~2 小时，DEAD 上限 7 天。
* random 可注入，抖动范围固定 ±20%。
*/
function nextInterval(failStreak, successRateValue, random = Math.random) {
	const H = HOUR_SECONDS;
	let base;
	if (failStreak === 0) base = successRateValue >= .8 ? H : 4 * H;
	else if (failStreak < 3) base = 6 * H;
	else base = Math.min(24 * H * 2 ** (failStreak - 3), 604800);
	const jitter = .8 + random() * .4;
	return Math.round(base * jitter);
}
function nextTestAt(now, failStreak, successRateValue, random = Math.random) {
	return now + nextInterval(failStreak, successRateValue, random);
}
function classify(state, options = {}) {
	if (state.lastTest === null) return "NEW";
	const now = options.now ?? Math.floor(Date.now() / 1e3);
	const goneAfterDays = options.goneAfterDays ?? 7;
	if (now - state.lastSeen > goneAfterDays * 86400) return "GONE";
	if (state.failStreak >= 3) return "DEAD";
	if (state.failStreak > 0) return "COLD";
	return successRate(state) >= .8 ? "HOT" : "WARM";
}
// src/incremental/scoring/score.ts
const DEFAULT_SCORE_PROFILE = "latency";
const SCORE_VERSION = 2;
const ewma = (previous, current, alpha = .3) => previous === null ? current : alpha * current + (1 - alpha) * previous;
function delayScore(delay) {
	if (delay === null || !Number.isFinite(delay) || delay <= 0) return 0;
	return Math.max(0, Math.min(1, 1 - delay / 5e3));
}
function speedScore(speed) {
	if (speed === null || !Number.isFinite(speed) || speed <= 0) return .5;
	return Math.max(0, Math.min(1, speed / 1e7));
}
/**
* 旧延迟的置信度：
* - failStreak 0/1/2/>=3 -> 1 / 0.5 / 0.2 / 0；
* - 提供 now 时再乘 lastOk 新鲜度，旧结果越接近 TTL 上限，延迟分权重越低；
* - 成功一次后 failStreak 归零，置信度恢复。
*/
function latencyConfidence(state, context = {}) {
	const streakFactor = state.failStreak >= 3 ? 0 : state.failStreak === 2 ? .2 : state.failStreak === 1 ? .5 : 1;
	if (state.lastOk === null) return 0;
	if (context.now === void 0) return streakFactor;
	const ttl = (context.resultTtlHours ?? 12) * 3600;
	if (ttl <= 0) return 0;
	return streakFactor * Math.max(0, Math.min(1, 1 - (context.now - state.lastOk) / ttl));
}
/**
* 综合评分：
* - latency：L2 默认，缺失速度时对 stability/delay 权重重归一化；
* - balanced：stability 0.4 + speed 0.3 + delay 0.3，速度缺失取 0.5；
* - speed：L3 档，速度缺失时回退 latency，避免没有带宽数据时被中性分稀释。
*/
function scoreNode(state, profile = DEFAULT_SCORE_PROFILE, context = {}) {
	const stability = successRate(state);
	const delay = delayScore(state.delayEwma) * latencyConfidence(state, context);
	if (profile === "latency" || profile === "speed" && state.speedEwma === null) return (stability * .4 + delay * .3) / .7;
	const speed = speedScore(state.speedEwma);
	if (profile === "speed") return stability * .2 + speed * .5 + delay * .3;
	return stability * .4 + speed * .3 + delay * .3;
}
// src/incremental/guard/canary.ts
/** 从长期稳定节点中挑金丝雀，按评分降序。 */
function pickCanaries(states, count, options = {}) {
	if (count <= 0) return [];
	const minTests = options.minTests ?? 2;
	const candidates = [...states].filter((state) => state.lastOk !== null && state.failStreak === 0 && state.testCnt >= minTests && successRate(state) >= .8);
	const context = {
		now: options.now,
		resultTtlHours: options.resultTtlHours
	};
	candidates.sort((a, b) => scoreNode(b, DEFAULT_SCORE_PROFILE, context) - scoreNode(a, DEFAULT_SCORE_PROFILE, context));
	return candidates.slice(0, count);
}
function canaryVerdict(results, threshold) {
	const considered = results.filter((result) => !result.skipped);
	const failed = considered.filter((result) => !result.ok).length;
	const total = considered.length;
	const failureRate = total > 0 ? failed / total : 0;
	return {
		total,
		failed,
		failureRate,
		environmentOk: total === 0 || failureRate <= threshold
	};
}
// src/incremental/store/io.ts
let sequence = 0;
function errorCode(error) {
	return error?.code;
}
async function readJsonFile(file) {
	try {
		return JSON.parse(await (0, node_fs_promises.readFile)(file, "utf8"));
	} catch (error) {
		if (errorCode(error) === "ENOENT") return null;
		throw error;
	}
}
/** 读取主文件；主文件损坏时回退 .bak。两者都不存在返回 null。 */
async function readJsonWithBackup(file) {
	try {
		return await readJsonFile(file);
	} catch (error) {
		require_logger.logger.warn(`[incremental] 无法解析缓存 ${file}: ${error.message}；尝试 .bak`);
	}
	try {
		return await readJsonFile(`${file}.bak`);
	} catch (error) {
		if (errorCode(error) === "ENOENT") return null;
		require_logger.logger.error(`[incremental] 备份缓存也无法解析 ${file}.bak: ${error.message}`);
		return null;
	}
}
async function atomicWriteJson(file, value, options = {}) {
	await (0, node_fs_promises.mkdir)(node_path.default.dirname(file), { recursive: true });
	if (options.backup) await (0, node_fs_promises.copyFile)(file, `${file}.bak`).catch((error) => {
		if (errorCode(error) !== "ENOENT") throw error;
	});
	const tmp = `${file}.${process.pid}.${++sequence}.tmp`;
	const text = `${JSON.stringify(value, null, 2)}\n`;
	await (0, node_fs_promises.writeFile)(tmp, text, "utf8");
	try {
		await (0, node_fs_promises.rename)(tmp, file);
	} catch (error) {
		await (0, node_fs_promises.rm)(tmp, { force: true }).catch(() => void 0);
		await (0, node_fs_promises.writeFile)(file, text, "utf8");
	}
}
// src/incremental/guard/drift.ts
function driftFile(dir) {
	return node_path.default.join(dir, "drift.json");
}
async function loadDriftState(dir) {
	try {
		const raw = JSON.parse(await (0, node_fs_promises.readFile)(driftFile(dir), "utf8"));
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
		const value = raw;
		if (typeof value.at !== "number" || typeof value.escalated !== "boolean" || typeof value.ratio !== "number" || typeof value.failureRate !== "number" || typeof value.sampled !== "number") return null;
		return {
			at: value.at,
			escalated: value.escalated,
			ratio: value.ratio,
			failureRate: value.failureRate,
			sampled: value.sampled
		};
	} catch {
		return null;
	}
}
async function saveDriftState(dir, state) {
	await (0, node_fs_promises.mkdir)(dir, { recursive: true });
	await atomicWriteJson(driftFile(dir), state);
}
function driftFailureRate(results) {
	const considered = results.filter((result) => !result.skipped);
	const failed = considered.filter((result) => !result.ok).length;
	return {
		total: considered.length,
		failed,
		failureRate: considered.length > 0 ? failed / considered.length : 0
	};
}
/** 漂移抽样失败率超阈值时，下一轮把抽样比例放大 3 倍。 */
function nextDriftState(previousRatio, results, threshold, now) {
	const { total, failureRate } = driftFailureRate(results);
	const escalated = total > 0 && failureRate > threshold;
	return {
		at: now,
		escalated,
		ratio: escalated ? Math.min(1, Math.max(previousRatio, .08) * 3) : previousRatio,
		failureRate,
		sampled: total
	};
}
// src/incremental/fingerprint.ts
const IGNORE = /* @__PURE__ */ new Set([
	"name",
	"udp",
	"tfo",
	"mptcp",
	"ip-version"
]);
/** 稳定序列化：对象 key 递归排序，数组保持原顺序。 */
function stableStringify(value) {
	if (value === void 0 || value === null) return "null";
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
	if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
	if (typeof value === "object") {
		const record = value;
		return `{${Object.keys(record).filter((key) => record[key] !== void 0).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(String(value));
}
/**
* 增量缓存指纹。name 等不影响可用性的字段不参与；
* 认证字段、传输参数、TLS 参数等全部参与，避免不同节点共用缓存。
*/
function fingerprint(proxy) {
	const normalized = {};
	for (const [key, value] of Object.entries(proxy)) if (!IGNORE.has(key)) normalized[key] = value;
	normalized.server = String(proxy.server ?? "").toLowerCase();
	normalized.port = Number(proxy.port ?? 0);
	return (0, node_crypto.createHash)("sha1").update(stableStringify(normalized)).digest("hex");
}
// src/incremental/reader.ts
/** 读取目录下所有 `*_nodp.yaml`。解析失败的单个文件只记录 warning，不中断整轮。 */
async function readNodpDir(dir, options = {}) {
	const suffix = options.suffix ?? "_nodp.yaml";
	const names = await listFiles(dir, suffix);
	const proxies = [];
	const entries = [];
	let total = 0;
	let invalid = 0;
	for (const name of names) {
		const file = node_path.default.join(dir, name);
		let text;
		try {
			text = await (0, node_fs_promises.readFile)(file, "utf8");
		} catch {
			continue;
		}
		try {
			const report = parseClashYamlReport(text);
			total += report.total;
			invalid += report.invalid.length;
			proxies.push(...report.proxies);
			entries.push({
				key: name.slice(0, -suffix.length),
				file,
				proxies: report.proxies
			});
		} catch {
			require_logger.logger.warn(`[incremental] 跳过无法解析的 nodp 文件: ${file}`);
		}
	}
	return {
		files: names.length,
		total,
		invalid,
		proxies,
		entries
	};
}
/** 按增量指纹去重，保留首次出现的节点。 */
function dedupeByFingerprint(proxies) {
	const seen = /* @__PURE__ */ new Set();
	const items = [];
	let duplicates = 0;
	for (const proxy of proxies) {
		const fp = fingerprint(proxy);
		if (seen.has(fp)) {
			duplicates++;
			continue;
		}
		seen.add(fp);
		items.push({
			fp,
			proxy
		});
	}
	return {
		items,
		duplicates
	};
}
// src/incremental/output/export.ts
function isFresh(state, now, ttlHours) {
	if (state.lastOk === null) return false;
	return now - state.lastOk <= ttlHours * 3600;
}
async function exportAvailable(store, options) {
	const exported = [];
	const scoreProfile = options.scoreProfile ?? "latency";
	const scoreContext = {
		now: options.now,
		resultTtlHours: options.resultTtlHours
	};
	for (const state of store.all()) {
		if (!isFresh(state, options.now, options.resultTtlHours)) continue;
		if (state.failStreak >= 3) continue;
		const proxy = store.getRaw(state.fp);
		if (!proxy) continue;
		const score = scoreNode(state, scoreProfile, scoreContext);
		const confidence = latencyConfidence(state, scoreContext);
		if (options.minScore !== void 0 && score < options.minScore) continue;
		exported.push({
			fp: state.fp,
			score,
			latencyConfidence: confidence,
			speedSource: state.speedEwma === null ? "missing" : "measured",
			state,
			proxy
		});
	}
	if (options.bypass && options.bypass.length > 0) {
		const seen = new Set(exported.map((item) => item.fp));
		for (const item of options.bypass) {
			if (seen.has(item.fp)) continue;
			seen.add(item.fp);
			const state = {
				fp: item.fp,
				server: String(item.proxy.server ?? ""),
				type: String(item.proxy.type ?? ""),
				firstSeen: options.now,
				lastSeen: options.now,
				lastTest: options.now,
				lastOk: options.now,
				testCnt: 0,
				okCnt: 0,
				failStreak: 0,
				delayEwma: null,
				speedEwma: null,
				nextTest: options.now,
				lastStage: "l2",
				lastError: "provider skipTest"
			};
			exported.push({
				fp: item.fp,
				score: 0,
				latencyConfidence: 0,
				speedSource: "missing",
				state,
				proxy: item.proxy
			});
		}
	}
	exported.sort((a, b) => b.score - a.score || (a.state.delayEwma ?? Number.MAX_SAFE_INTEGER) - (b.state.delayEwma ?? Number.MAX_SAFE_INTEGER));
	const yamlFile = node_path.default.join(options.dir, "available.yaml");
	const jsonFile = node_path.default.join(options.dir, "available.json");
	const summaryFile = node_path.default.join(options.dir, "summary.json");
	const averageLatencyConfidence = exported.length > 0 ? exported.reduce((sum, item) => sum + item.latencyConfidence, 0) / exported.length : 0;
	await writeProxyFile(yamlFile, exported.map((item) => item.proxy));
	await atomicWriteJson(jsonFile, {
		generatedAt: options.now,
		count: exported.length,
		scoreProfile,
		scoreVersion: 2,
		speedSource: {
			measured: exported.filter((item) => item.speedSource === "measured").length,
			missing: exported.filter((item) => item.speedSource === "missing").length
		},
		latencyConfidence: {
			average: averageLatencyConfidence,
			zero: exported.filter((item) => item.latencyConfidence === 0).length
		},
		nodes: exported.map((item) => ({
			fp: item.fp,
			score: item.score,
			scoreProfile,
			speedSource: item.speedSource,
			latencyConfidence: item.latencyConfidence,
			state: item.state,
			proxy: item.proxy
		}))
	});
	await atomicWriteJson(summaryFile, {
		generatedAt: options.now,
		count: exported.length,
		resultTtlHours: options.resultTtlHours,
		minScore: options.minScore ?? null,
		scoreProfile,
		scoreVersion: 2,
		speedSource: {
			measured: exported.filter((item) => item.speedSource === "measured").length,
			missing: exported.filter((item) => item.speedSource === "missing").length
		},
		latencyConfidence: {
			average: averageLatencyConfidence,
			zero: exported.filter((item) => item.latencyConfidence === 0).length
		}
	});
	return {
		count: exported.length,
		yamlFile,
		jsonFile,
		summaryFile,
		scoreProfile,
		scoreVersion: 2,
		measured: exported.filter((item) => item.speedSource === "measured").length,
		missing: exported.filter((item) => item.speedSource === "missing").length,
		averageLatencyConfidence,
		nodes: exported
	};
}
// src/tester/manifest.ts
const TESTED_MANIFEST_FILE = ".manifest.json";
let tmpSequence = 0;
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
		groupBy: config.group.by
	}));
}
function manifestFile(dir) {
	return node_path.default.join(dir, TESTED_MANIFEST_FILE);
}
async function writeFileAtomic(file, text) {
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
async function writeTestedManifest(dir, manifest) {
	await writeFileAtomic(manifestFile(dir), `${JSON.stringify(manifest, null, 2)}\n`);
}
function isRecord$1(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isEngine(value) {
	return value === "mihomo" || value === "tcp";
}
function parseFile(value) {
	if (!isRecord$1(value)) return null;
	const { key, yaml, report, total, ok, bypassed, engine, sha256, reportSha256 } = value;
	if (typeof key !== "string" || typeof yaml !== "string" || typeof report !== "string" || typeof total !== "number" || typeof ok !== "number" || typeof bypassed !== "number" || !isEngine(engine) || typeof sha256 !== "string" || typeof reportSha256 !== "string") return null;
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
// src/incremental/output/tested.ts
let nextSnapshot = 1;
function abortError$1() {
	const error = /* @__PURE__ */ new Error("测速任务已取消");
	error.name = "AbortError";
	return error;
}
function throwIfAborted(signal) {
	if (signal?.aborted) throw abortError$1();
}
function snapshotId(epoch) {
	return `${String(epoch ?? 0).padStart(6, "0")}-${Date.now()}-${process.pid}-${++nextSnapshot}`;
}
function isStateAvailable(state, now, ttlHours) {
	if (!state) return false;
	if (state.lastStage !== "l2") return false;
	if (state.lastOk === null) return false;
	if (state.failStreak !== 0) return false;
	return now - state.lastOk <= ttlHours * 3600;
}
function resolveProviderInfo(fileKey, proxyName, meta, modeByProvider, modeByFile) {
	const provider = meta[fileKey]?.[proxyName];
	if (provider !== void 0) return {
		provider,
		mode: modeByProvider.get(provider) ?? "normal"
	};
	return {
		provider: void 0,
		mode: modeByFile.get(fileKey) ?? "normal"
	};
}
function compactState(state) {
	if (!state) return void 0;
	return {
		lastTest: state.lastTest,
		lastOk: state.lastOk,
		testCnt: state.testCnt,
		okCnt: state.okCnt,
		failStreak: state.failStreak,
		delayEwma: state.delayEwma,
		nextTest: state.nextTest,
		lastStage: state.lastStage,
		lastError: state.lastError
	};
}
async function cleanupSnapshots(testedDir, keep) {
	const root = node_path.default.join(testedDir, ".snapshots");
	let names;
	try {
		names = await (0, node_fs_promises.readdir)(root);
	} catch {
		return;
	}
	const keepSet = /* @__PURE__ */ new Set([keep]);
	const previous = names.filter((name) => name !== keep).sort().at(-1);
	if (previous) keepSet.add(previous);
	await Promise.all(names.filter((name) => !keepSet.has(name)).map((name) => (0, node_fs_promises.rm)(node_path.default.join(root, name), {
		recursive: true,
		force: true
	})));
}
async function cleanupOrphans(testedDir, keys) {
	let names;
	try {
		names = await (0, node_fs_promises.readdir)(testedDir);
	} catch {
		return;
	}
	const targets = [];
	for (const name of names) if (name.endsWith("_tested.yaml")) {
		if (!keys.has(name.slice(0, -12))) targets.push(name);
	} else if (name.endsWith("_tested.report.json")) {
		if (!keys.has(name.slice(0, -19))) targets.push(name);
	}
	await Promise.all(targets.map((name) => (0, node_fs_promises.rm)(node_path.default.join(testedDir, name), { force: true })));
}
/**
* 把增量测速结果写成与旧 Stage 3 兼容的 tested 快照。
*
* - 每个 `{key}_nodp.yaml` 对应一个 `{key}_tested.yaml`
* - 只输出缓存中仍可用（lastOk 在 TTL 内且未连续失败）的节点
* - provider mode=skipTest 的节点不测速，按原顺序追加
* - manifest 最后写入；失败/取消时不提交
*/
async function writeTestedSnapshot(options) {
	const { dir: testedDir, config, store } = options;
	const modeByProvider = new Map(config.providers.map((provider) => [provider.name, provider.mode]));
	const modeByFile = new Map(config.providers.map((provider) => [sanitizeFileName(provider.name), provider.mode]));
	const skippedFps = options.skippedFps ?? /* @__PURE__ */ new Set();
	const snapshot = snapshotId(options.epoch);
	const snapshotDir = node_path.default.join(testedDir, ".snapshots", snapshot);
	const generatedAt = options.generatedAt ?? (/* @__PURE__ */ new Date()).toISOString();
	const testHash = testConfigHash(config);
	const expectedProvidersHash = providersHash(config.providers);
	const files = [];
	const manifestFiles = [];
	const pendingFlat = [];
	const fileSummaries = [];
	const testedOkFps = /* @__PURE__ */ new Set();
	const providerByFp = /* @__PURE__ */ new Map();
	const nameByFp = /* @__PURE__ */ new Map();
	let committed = false;
	try {
		await (0, node_fs_promises.mkdir)(snapshotDir, { recursive: true });
		for (const file of options.nodpFiles) {
			throwIfAborted(options.signal);
			const rows = [];
			const good = [];
			const bypass = [];
			let failed = 0;
			let skipped = 0;
			for (const proxy of file.proxies) {
				const fp = fingerprint(proxy);
				const info = resolveProviderInfo(file.key, proxy.name, options.nodpMeta, modeByProvider, modeByFile);
				if (info.mode === "unused") continue;
				const state = store.get(fp);
				const availableNode = options.availableNodes?.get(fp);
				providerByFp.set(fp, info.provider ?? null);
				nameByFp.set(fp, proxy.name);
				if (info.mode === "skipTest") {
					bypass.push(proxy);
					testedOkFps.add(fp);
					rows.push({
						proxy,
						fp,
						provider: info.provider,
						mode: info.mode,
						state,
						availableNode,
						result: {
							ok: true,
							bypassed: true,
							bypassReason: "provider skipTest"
						}
					});
					continue;
				}
				const isSkipped = skippedFps.has(fp);
				if ((availableNode ? true : options.availableFps ? options.availableFps.has(fp) : isStateAvailable(state, options.now, options.resultTtlHours)) && !isSkipped) {
					const latency = state?.delayEwma ?? 0;
					good.push({
						proxy,
						latency
					});
					testedOkFps.add(fp);
					rows.push({
						proxy,
						fp,
						provider: info.provider,
						mode: info.mode,
						state,
						availableNode,
						result: {
							ok: true,
							latency
						}
					});
				} else {
					if (isSkipped) skipped += 1;
					else failed += 1;
					rows.push({
						proxy,
						fp,
						provider: info.provider,
						mode: info.mode,
						state,
						availableNode,
						result: {
							ok: false,
							...isSkipped ? { skipped: true } : {},
							error: state?.lastError ?? (isSkipped ? "引擎无法测试此节点" : "未通过测速")
						}
					});
				}
			}
			good.sort((a, b) => a.latency - b.latency);
			const selected = [...good.map((item) => item.proxy), ...bypass];
			const normal = rows.length - bypass.length;
			const total = rows.length;
			const ok = good.length + bypass.length;
			const yaml = toYaml(selected);
			const report = `${JSON.stringify({
				config: {
					requestedEngine: options.requestedEngine,
					testUrl: options.testUrl,
					timeoutMs: options.timeoutMs,
					concurrency: options.concurrency,
					updateIntervalMs: config.updateInterval,
					cacheFingerprint: config.test.cacheFingerprint,
					force: Boolean(options.force),
					providerModes: Object.fromEntries(modeByProvider),
					engine: options.engine,
					incremental: true
				},
				engine: options.engine,
				testUrl: options.testUrl,
				timeoutMs: options.timeoutMs,
				generatedAt,
				...options.availableFile ? {
					availableFile: node_path.default.relative(testedDir, options.availableFile).split(node_path.default.sep).join("/"),
					availableCount: options.availableNodes?.size ?? null
				} : {},
				total,
				tested: normal,
				bypassed: bypass.length,
				ok,
				failed,
				skipped,
				results: rows.map(({ proxy, fp, provider, mode, state, availableNode, result }) => ({
					name: proxy.name,
					type: proxy.type,
					server: proxy.server,
					port: proxy.port,
					fp,
					provider: provider ?? null,
					mode,
					available: result.ok === true,
					...availableNode ? {
						score: availableNode.score,
						latencyConfidence: availableNode.latencyConfidence,
						speedSource: availableNode.speedSource
					} : {},
					...compactState(state) ? { state: compactState(state) } : {},
					...result
				}))
			}, null, 2)}\n`;
			const yamlName = `${file.key}_tested.yaml`;
			const reportName = `${file.key}_tested.report.json`;
			await writeFileAtomic(node_path.default.join(snapshotDir, yamlName), yaml);
			await writeFileAtomic(node_path.default.join(snapshotDir, reportName), report);
			manifestFiles.push({
				key: file.key,
				yaml: `.snapshots/${snapshot}/${yamlName}`,
				report: `.snapshots/${snapshot}/${reportName}`,
				total,
				ok,
				bypassed: bypass.length,
				engine: options.engine,
				sha256: hashText(yaml),
				reportSha256: hashText(report)
			});
			files.push({
				key: file.key,
				total,
				ok,
				path: node_path.default.join(testedDir, yamlName),
				reportPath: node_path.default.join(testedDir, reportName),
				engine: options.engine,
				bypassed: bypass.length,
				cached: false
			});
			pendingFlat.push({
				key: file.key,
				yaml,
				report
			});
			fileSummaries.push({
				key: file.key,
				total,
				ok,
				failed,
				skipped,
				bypassed: bypass.length
			});
		}
		throwIfAborted(options.signal);
		await writeTestedManifest(testedDir, {
			version: 1,
			source: options.source,
			epoch: options.epoch ?? 0,
			generatedAt,
			providersHash: expectedProvidersHash,
			testHash,
			files: manifestFiles
		});
		committed = true;
		for (const item of pendingFlat) {
			await writeFileAtomic(node_path.default.join(testedDir, `${item.key}_tested.yaml`), item.yaml);
			await writeFileAtomic(node_path.default.join(testedDir, `${item.key}_tested.report.json`), item.report);
		}
		const availableEntries = options.availableNodes ? [...options.availableNodes.values()] : [];
		const missingFromTested = availableEntries.filter((node) => !testedOkFps.has(node.fp)).map((node) => ({
			fp: node.fp,
			name: node.proxy.name,
			provider: providerByFp.get(node.fp) ?? null,
			reason: skippedFps.has(node.fp) ? "skipped by engine" : "missing from tested snapshot",
			score: node.score,
			latencyConfidence: node.latencyConfidence,
			state: compactState(node.state)
		}));
		const extraInTested = [...testedOkFps].filter((fp) => !options.availableNodes?.has(fp)).map((fp) => ({
			fp,
			name: nameByFp.get(fp) ?? null,
			provider: providerByFp.get(fp) ?? null
		}));
		await writeFileAtomic(node_path.default.join(testedDir, "incremental-comparison.json"), `${JSON.stringify({
			version: 1,
			source: options.source,
			generatedAt,
			force: Boolean(options.force),
			engine: options.engine,
			availableFile: options.availableFile ? node_path.default.relative(testedDir, options.availableFile).split(node_path.default.sep).join("/") : null,
			availableCount: options.availableNodes?.size ?? null,
			testedOk: testedOkFps.size,
			matched: availableEntries.filter((node) => testedOkFps.has(node.fp)).length,
			missingFromTested,
			extraInTested,
			files: fileSummaries
		}, null, 2)}\n`);
		await cleanupOrphans(testedDir, new Set(files.map((file) => file.key)));
		await cleanupSnapshots(testedDir, snapshot);
		return {
			dir: testedDir,
			summary: {
				engine: options.engine,
				files
			}
		};
	} finally {
		if (!committed) await (0, node_fs_promises.rm)(snapshotDir, {
			recursive: true,
			force: true
		}).catch(() => void 0);
	}
}
// src/incremental/scheduler/select-due.ts
function shuffle(items, random) {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		const tmp = out[i];
		out[i] = out[j];
		out[j] = tmp;
	}
	return out;
}
/**
* 选出本轮待测集合：所有到期节点 + 未到期节点中按比例随机抽样的漂移检测节点。
* 到期节点不会再进入抽样集合。
*/
function selectDue(states, options) {
	const all = [...states];
	if (options.full) return {
		due: all,
		sampled: []
	};
	const due = [];
	const notDue = [];
	for (const state of all) if (state.nextTest <= options.now) due.push(state);
	else notDue.push(state);
	const ratio = Math.max(0, Math.min(1, options.sampleRatio));
	const sampleCount = Math.min(notDue.length, Math.floor(notDue.length * ratio));
	return {
		due,
		sampled: sampleCount > 0 ? shuffle(notDue, options.random ?? Math.random).slice(0, sampleCount) : []
	};
}
// src/incremental/stages/l0.ts
const DEFAULT_SUPPORTED_TYPES = /* @__PURE__ */ new Set([
	"ss",
	"ssr",
	"vmess",
	"vless",
	"trojan",
	"hysteria",
	"hysteria2",
	"tuic",
	"wireguard",
	"http",
	"socks5",
	"anytls"
]);
function isBlockedIpv4(ip) {
	const parts = ip.split(".").map(Number);
	if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
	const [a, b] = parts;
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	if (a === 198 && (b === 18 || b === 19)) return true;
	if (a >= 224) return true;
	return false;
}
function isBlockedIpv6(ip) {
	const value = ip.toLowerCase();
	if (value === "::" || value === "::1") return true;
	if (value.startsWith("fc") || value.startsWith("fd")) return true;
	if (value.startsWith("fe8") || value.startsWith("fe9") || value.startsWith("fea") || value.startsWith("feb")) return true;
	if (value.startsWith("ff")) return true;
	if (value.startsWith("2001:db8:")) return true;
	if (value.startsWith("::ffff:")) return isBlockedIpv4(value.slice(7));
	return false;
}
function isBlockedAddress(address) {
	const version = node_net.default.isIP(address);
	if (version === 4) return isBlockedIpv4(address);
	if (version === 6) return isBlockedIpv6(address);
	return false;
}
function staticValidation(proxy, supportedTypes) {
	const type = String(proxy.type ?? "").toLowerCase();
	if (!supportedTypes.has(type)) return `不支持的 type: ${type || "(空)"}`;
	const server = String(proxy.server ?? "").trim();
	if (!server) return "server 为空";
	const port = Number(proxy.port);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return `端口非法: ${String(proxy.port)}`;
	const prepared = require_proxy_compat.prepareProxyForClash({
		...proxy,
		type,
		server,
		port
	});
	if (prepared.errors.length > 0) return `缺少必填字段: ${prepared.errors.join(", ")}`;
	if (!Boolean(proxy["dialer-proxy"] ?? proxy.dialerProxy) && node_net.default.isIP(server) && isBlockedAddress(server)) return `内网/保留地址: ${server}`;
	return null;
}
async function l0Filter(items, options = {}) {
	const concurrency = options.concurrency ?? 100;
	const supportedTypes = options.supportedTypes ?? DEFAULT_SUPPORTED_TYPES;
	const accepted = [];
	const rejected = [];
	await require_pool.pool(items, concurrency, async ({ fp, proxy }) => {
		const name = String(proxy.name ?? `${proxy.type}-${proxy.server}:${proxy.port}`);
		const staticError = staticValidation(proxy, supportedTypes);
		if (staticError) {
			rejected.push({
				fp,
				name,
				reason: staticError
			});
			return;
		}
		const prepared = require_proxy_compat.prepareProxyForClash({
			...proxy,
			type: String(proxy.type).toLowerCase()
		});
		accepted.push({
			fp,
			proxy: prepared.proxy
		});
	});
	return {
		accepted,
		rejected
	};
}
// src/incremental/stages/l1.ts
const UDP_TYPES = /* @__PURE__ */ new Set([
	"hysteria",
	"hysteria2",
	"tuic",
	"wireguard"
]);
function isUdpType(type) {
	return UDP_TYPES.has(String(type ?? "").toLowerCase());
}
function abortError() {
	const error = /* @__PURE__ */ new Error("测速任务已取消");
	error.name = "AbortError";
	return error;
}
/**
* L1 TCP 预筛：
* - UDP 协议不探测，直接进入 L2。
* - 每个 TCP 节点独立探测，不再用同 server 的代表端口推断其他端口。
*/
async function l1Filter(items, options = {}) {
	if (options.signal?.aborted) throw abortError();
	const timeoutMs = options.timeoutMs ?? 1500;
	const concurrency = options.concurrency ?? 800;
	const connect = options.connect ?? tcpConnect;
	const outcomes = [];
	const nextFps = /* @__PURE__ */ new Set();
	const udp = items.filter((item) => isUdpType(item.proxy.type));
	const tcp = items.filter((item) => !isUdpType(item.proxy.type));
	for (const item of udp) {
		outcomes.push({
			fp: item.fp,
			ok: true,
			skipped: true,
			error: "UDP 协议跳过 L1"
		});
		nextFps.add(item.fp);
	}
	await require_pool.pool(tcp, concurrency, async (item) => {
		if (options.signal?.aborted) throw abortError();
		try {
			const latency = await connect(String(item.proxy.server), Number(item.proxy.port), timeoutMs, options.signal);
			outcomes.push({
				fp: item.fp,
				ok: true,
				latency
			});
			nextFps.add(item.fp);
		} catch (error) {
			const message = error.message;
			outcomes.push({
				fp: item.fp,
				ok: false,
				error: message
			});
		}
	});
	return {
		next: items.filter((item) => nextFps.has(item.fp)),
		outcomes
	};
}
// src/incremental/stages/l2.ts
/**
* L2：按 batchSize 分批，最多同时启动 instances 个 mihomo 进程。
* 每个 batch 内部复用 tester/mihomo 的非法节点剔除与清理逻辑。
*/
async function l2Test(items, options, deps = {}) {
	if (items.length === 0) return [];
	const requestedBatchSize = Math.max(1, Math.floor(options.batchSize ?? 800));
	const batchSize = options.groupDelay && options.groupBatchCap !== false ? Math.min(requestedBatchSize, Math.max(1, Math.floor(options.concurrency))) : requestedBatchSize;
	const instances = Math.max(1, Math.floor(options.instances ?? 1));
	const test = deps.test ?? testWithMihomo;
	const batches = [];
	for (let i = 0; i < items.length; i += batchSize) batches.push(items.slice(i, i + batchSize));
	return (await require_pool.pool(batches, instances, async (batch) => {
		const results = await test(batch.map((item) => item.proxy), {
			mihomoPath: options.mihomoPath,
			url: options.url,
			timeout: options.timeoutMs,
			concurrency: options.concurrency,
			signal: options.signal,
			testConfig: {
				...options.dns ? { dns: options.dns } : {},
				...options.unifiedDelay !== void 0 ? { unifiedDelay: options.unifiedDelay } : {},
				...options.logLevel ? { logLevel: options.logLevel } : {},
				...options.groupDelay !== void 0 ? { groupDelay: options.groupDelay } : {},
				...options.groupDelayTimeoutMs !== void 0 ? { groupDelayTimeoutMs: options.groupDelayTimeoutMs } : {},
				...options.groupDelayFallback !== void 0 ? { groupDelayFallback: options.groupDelayFallback } : {}
			}
		}, options.deps);
		return batch.map((item, index) => ({
			fp: item.fp,
			result: results[index] ?? {
				ok: false,
				error: "mihomo 未返回结果"
			}
		}));
	})).flat().map(({ fp, result }) => ({
		fp,
		ok: result.ok,
		...result.latency !== void 0 ? { latency: result.latency } : {},
		...result.error !== void 0 ? { error: result.error } : {},
		...result.skipped !== void 0 ? { skipped: result.skipped } : {}
	}));
}
// src/incremental/store/base-store.ts
var BaseNodeStore = class {
	states = /* @__PURE__ */ new Map();
	nodes = /* @__PURE__ */ new Map();
	statesDirty = false;
	nodesDirty = false;
	get(fp) {
		return this.states.get(fp);
	}
	all() {
		return this.states.values();
	}
	getRaw(fp) {
		return this.nodes.get(fp);
	}
	upsertMany(items, now) {
		for (const { fp, raw } of items) {
			const existing = this.states.get(fp);
			const previous = this.nodes.get(fp);
			if (!existing) {
				this.states.set(fp, {
					fp,
					server: String(raw.server ?? ""),
					type: String(raw.type ?? ""),
					firstSeen: now,
					lastSeen: now,
					lastTest: null,
					lastOk: null,
					testCnt: 0,
					okCnt: 0,
					failStreak: 0,
					delayEwma: null,
					speedEwma: null,
					nextTest: 0
				});
				this.statesDirty = true;
			} else {
				existing.lastSeen = now;
				existing.server = String(raw.server ?? existing.server);
				existing.type = String(raw.type ?? existing.type);
				this.statesDirty = true;
			}
			if (!previous || stableStringify(previous) !== stableStringify(raw)) {
				this.nodes.set(fp, raw);
				this.nodesDirty = true;
			}
		}
	}
	update(fp, patch) {
		const state = this.states.get(fp);
		if (!state) return;
		this.states.set(fp, {
			...state,
			...patch,
			fp
		});
		this.statesDirty = true;
	}
	deleteMany(fps) {
		for (const fp of fps) {
			const deletedState = this.states.delete(fp);
			const deletedNode = this.nodes.delete(fp);
			this.statesDirty = this.statesDirty || deletedState;
			this.nodesDirty = this.nodesDirty || deletedNode;
		}
	}
	markClean() {
		this.statesDirty = false;
		this.nodesDirty = false;
	}
	hasDirty() {
		return this.statesDirty || this.nodesDirty;
	}
};
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNumber(value) {
	return typeof value === "number" && Number.isFinite(value);
}
function optionalNumber(value) {
	return isNumber(value) ? value : null;
}
function migrateNodesFile(value) {
	if (!isRecord(value) || !isNumber(value.version) || !isRecord(value.nodes)) throw new Error("nodes.json 格式不受支持");
	if (value.version > 1) throw new Error(`nodes.json 版本 ${value.version} 高于当前支持版本 1`);
	const nodes = {};
	for (const [fp, raw] of Object.entries(value.nodes)) if (isRecord(raw) && typeof raw.type === "string") nodes[fp] = raw;
	return {
		version: 1,
		nodes
	};
}
function normalizeState(fp, value) {
	if (!isRecord(value)) return null;
	const firstSeen = isNumber(value.firstSeen) ? value.firstSeen : 0;
	const lastSeen = isNumber(value.lastSeen) ? value.lastSeen : firstSeen;
	return {
		fp,
		server: typeof value.server === "string" ? value.server : "",
		type: typeof value.type === "string" ? value.type : "",
		firstSeen,
		lastSeen,
		lastTest: optionalNumber(value.lastTest),
		lastOk: optionalNumber(value.lastOk),
		testCnt: isNumber(value.testCnt) ? value.testCnt : 0,
		okCnt: isNumber(value.okCnt) ? value.okCnt : 0,
		failStreak: isNumber(value.failStreak) ? value.failStreak : 0,
		delayEwma: optionalNumber(value.delayEwma),
		speedEwma: optionalNumber(value.speedEwma),
		nextTest: isNumber(value.nextTest) ? value.nextTest : 0,
		...value.lastStage === "l0" || value.lastStage === "l1" || value.lastStage === "l2" ? { lastStage: value.lastStage } : {},
		...typeof value.lastError === "string" ? { lastError: value.lastError } : {}
	};
}
function migrateStateFile(value) {
	if (!isRecord(value) || !isNumber(value.version) || !isRecord(value.states)) throw new Error("state.json 格式不受支持");
	if (value.version > 1) throw new Error(`state.json 版本 ${value.version} 高于当前支持版本 1`);
	const states = {};
	for (const [fp, state] of Object.entries(value.states)) {
		const normalized = normalizeState(fp, state);
		if (normalized) states[fp] = normalized;
	}
	return {
		version: 1,
		savedAt: isNumber(value.savedAt) ? value.savedAt : 0,
		states
	};
}
// src/incremental/store/json-store.ts
function nodesFile(dir) {
	return node_path.default.join(dir, "nodes.json");
}
function stateFile(dir) {
	return node_path.default.join(dir, "state.json");
}
var JsonNodeStore = class extends BaseNodeStore {
	dir;
	backup;
	constructor(dir, options = {}) {
		super();
		this.dir = dir;
		this.backup = options.backup ?? true;
	}
	async load() {
		this.states.clear();
		this.nodes.clear();
		const rawNodes = await readJsonWithBackup(nodesFile(this.dir));
		if (rawNodes !== null) {
			const parsed = migrateNodesFile(rawNodes);
			for (const [fp, raw] of Object.entries(parsed.nodes)) this.nodes.set(fp, raw);
		}
		const rawState = await readJsonWithBackup(stateFile(this.dir));
		if (rawState !== null) {
			const parsed = migrateStateFile(rawState);
			for (const [fp, state] of Object.entries(parsed.states)) this.states.set(fp, state);
		}
		this.markClean();
	}
	async flush() {
		if (this.nodesDirty) {
			await atomicWriteJson(nodesFile(this.dir), {
				version: 1,
				nodes: Object.fromEntries(this.nodes)
			}, { backup: this.backup });
			this.nodesDirty = false;
		}
		if (this.statesDirty) {
			await atomicWriteJson(stateFile(this.dir), {
				version: 1,
				savedAt: Math.floor(Date.now() / 1e3),
				states: Object.fromEntries(this.states)
			}, { backup: this.backup });
			this.statesDirty = false;
		}
	}
};
// src/incremental/store/lock.ts
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var StoreLockTimeoutError = class extends Error {
	code = "ELOCKTIMEOUT";
	constructor(file) {
		super(`等待缓存锁超时: ${file}`);
		this.name = "StoreLockTimeoutError";
	}
};
function isPidAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code !== "ESRCH";
	}
}
async function lockIsStale(file, staleMs) {
	try {
		const [text, info] = await Promise.all([(0, node_fs_promises.readFile)(file, "utf8"), (0, node_fs_promises.stat)(file)]);
		if (!isPidAlive(Number(text.trim().split(/\s+/)[0]))) return true;
		return Date.now() - info.mtimeMs > staleMs;
	} catch {
		return true;
	}
}
/**
* 单写者锁：open(..., 'wx') 原子创建。超过 staleMs 或 PID 不存在时自动清理。
* 拿不到锁时等待，超时后抛错。
*/
async function acquireStoreLock(dir, options = {}) {
	const timeoutMs = options.timeoutMs ?? 5e3;
	const staleMs = options.staleMs ?? 3e4;
	const retryMs = options.retryMs ?? 100;
	const file = node_path.default.join(dir, ".lock");
	const deadline = Date.now() + timeoutMs;
	await (0, node_fs_promises.mkdir)(dir, { recursive: true });
	for (;;) try {
		const handle = await (0, node_fs_promises.open)(file, "wx");
		await handle.writeFile(`${process.pid} ${Date.now()}\n`, "utf8");
		await handle.close();
		const heartbeatMs = Math.max(50, Math.floor(staleMs / 3));
		const heartbeat = setInterval(() => {
			const now = /* @__PURE__ */ new Date();
			(0, node_fs_promises.utimes)(file, now, now).catch(() => {});
		}, heartbeatMs);
		heartbeat.unref?.();
		let released = false;
		return {
			file,
			async release() {
				if (released) return;
				released = true;
				clearInterval(heartbeat);
				if (await (0, node_fs_promises.readFile)(file, "utf8").then((text) => Number(text.trim().split(/\s+/)[0])).catch(() => NaN) === process.pid) await (0, node_fs_promises.rm)(file, { force: true });
			}
		};
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
		if (await lockIsStale(file, staleMs)) {
			await (0, node_fs_promises.rm)(file, { force: true });
			continue;
		}
		if (Date.now() >= deadline) throw new StoreLockTimeoutError(file);
		await sleep(retryMs);
	}
}
// src/incremental/store/meta.ts
function metaFile(dir) {
	return node_path.default.join(dir, "meta.json");
}
async function loadMeta(dir) {
	try {
		const raw = JSON.parse(await (0, node_fs_promises.readFile)(metaFile(dir), "utf8"));
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { lastFullAt: 0 };
		const value = raw;
		return { lastFullAt: typeof value.lastFullAt === "number" ? value.lastFullAt : 0 };
	} catch {
		return { lastFullAt: 0 };
	}
}
async function saveMeta(dir, meta) {
	await atomicWriteJson(metaFile(dir), meta);
}
// src/incremental/runner.ts
function uniqueStates(states) {
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const state of states) {
		if (seen.has(state.fp)) continue;
		seen.add(state.fp);
		out.push(state);
	}
	return out;
}
/**
* 当前 L0 只做静态过滤，被拒绝的节点会长期保留 `lastStage = l0`。
* 这些状态不是旧 DNS/L1 预筛残留，不应反复提示用户 `--force`。
*/
function isStaticL0Reason(reason) {
	if (!reason) return false;
	return /^(不支持的 type:|server 为空|端口非法:|缺少必填字段:|内网\/保留地址:)/.test(reason);
}
/** 统计旧 DNS-L0 / L1 预筛残留；当前静态 L0 拒绝不计入。 */
function countLegacyPrecheck(states) {
	return states.filter((state) => state.lastStage === "l1" || state.lastStage === "l0" && !isStaticL0Reason(state.lastError)).length;
}
function resultToOutcome(fp, result) {
	return {
		fp,
		ok: result.ok,
		...result.latency !== void 0 ? { latency: result.latency } : {},
		...result.error !== void 0 ? { error: result.error } : {},
		...result.skipped !== void 0 ? { skipped: result.skipped } : {}
	};
}
function toMihomoDns(dns) {
	if (!dns) return void 0;
	const out = { enable: dns.enable };
	if (dns.ipv6 !== void 0) out.ipv6 = dns.ipv6;
	if (dns["use-hosts"] !== void 0) out["use-hosts"] = dns["use-hosts"];
	for (const key of [
		"default-nameserver",
		"nameserver",
		"proxy-server-nameserver",
		"direct-nameserver"
	]) {
		const value = dns[key];
		if (value && value.length > 0) out[key] = value;
	}
	return out;
}
async function runIncremental(options) {
	const started = performance.now();
	const now = options.now ?? Math.floor(Date.now() / 1e3);
	if (!options.configObject && !options.config) throw new Error("runIncremental 需要 config 或 configObject");
	const config = options.configObject ?? await require_load.loadConfig(options.config);
	const source = validateSourceId(options.source ?? "custom");
	const sourceOutput = node_path.default.resolve(options.configObject ? config.outputDir : node_path.default.join(config.outputDir, source));
	const inputDir = options.inputDir !== void 0 ? node_path.default.resolve(options.inputDir) : config.incremental.inputDir ?? node_path.default.join(sourceOutput, "nodp");
	const storeDir = options.storeDir !== void 0 ? node_path.default.resolve(options.storeDir) : config.incremental.storeDir ?? node_path.default.join(sourceOutput, "incremental");
	const outputDir = options.outputDir !== void 0 ? node_path.default.resolve(options.outputDir) : config.incremental.outputDir ?? node_path.default.join(storeDir, "available");
	const deps = options.deps ?? {};
	const random = deps.random ?? Math.random;
	let lock;
	if (options.lock !== false) lock = await acquireStoreLock(storeDir);
	try {
		const read = await readNodpDir(inputDir);
		if (read.files === 0) throw new Error(`没有找到 *_nodp.yaml：${inputDir}。请先运行 dedupe，或用 --dir 指定目录。`);
		const nodpMeta = await readNodpMeta(inputDir).catch(() => ({}));
		const modeByProvider = new Map(config.providers.map((provider) => [provider.name, provider.mode]));
		const modeByFile = new Map(config.providers.map((provider) => [sanitizeFileName(provider.name), provider.mode]));
		const bypassFps = /* @__PURE__ */ new Set();
		const ignoredFps = /* @__PURE__ */ new Set();
		for (const entry of read.entries) for (const proxy of entry.proxies) {
			const provider = nodpMeta[entry.key]?.[proxy.name];
			const mode = (provider !== void 0 ? modeByProvider.get(provider) : void 0) ?? modeByFile.get(entry.key) ?? "normal";
			if (mode === "skipTest") bypassFps.add(fingerprint(proxy));
			else if (mode === "unused") ignoredFps.add(fingerprint(proxy));
		}
		const deduped = dedupeByFingerprint(read.proxies.filter((proxy) => !ignoredFps.has(fingerprint(proxy))));
		const limited = options.limit !== void 0 && options.limit > 0 ? deduped.items.slice(0, options.limit) : deduped.items;
		const testable = limited.filter((item) => !bypassFps.has(item.fp));
		const bypass = limited.filter((item) => bypassFps.has(item.fp));
		const processFps = new Set(testable.map((item) => item.fp));
		const store = new JsonNodeStore(storeDir);
		await store.load();
		store.upsertMany(limited.map((item) => ({
			fp: item.fp,
			raw: item.proxy
		})), now);
		const meta = await loadMeta(storeDir);
		const fullHours = config.incremental.scheduler.fullRunEveryHours;
		const autoFull = now - meta.lastFullAt >= fullHours * 3600;
		const full = Boolean(options.full || options.force || autoFull);
		if (full) await saveMeta(storeDir, { lastFullAt: now });
		const states = [...store.all()];
		const legacyPrecheck = countLegacyPrecheck(states);
		if (!full && legacyPrecheck > 0) require_logger.logger.warn(`[incremental] 检测到 ${legacyPrecheck} 个旧 L0/L1 预筛状态（非当前静态过滤）；首次切换到无 DNS/advisory 方案后请执行一次 --force`);
		const drift = await loadDriftState(storeDir);
		const baseRatio = options.sampleRatio ?? config.incremental.scheduler.sampleRatio;
		const selection = selectDue(states, {
			now,
			sampleRatio: options.sampleRatio !== void 0 ? options.sampleRatio : drift?.escalated === true ? Math.max(baseRatio, drift.ratio) : baseRatio,
			full,
			random
		});
		const due = selection.due.filter((state) => processFps.has(state.fp));
		const sampled = selection.sampled.filter((state) => processFps.has(state.fp));
		const dueFps = new Set([...due, ...sampled].map((state) => state.fp));
		const canaries = pickCanaries(options.limit !== void 0 ? states.filter((state) => processFps.has(state.fp)) : states, config.incremental.guard.canaryCount, {
			now,
			resultTtlHours: config.incremental.scheduler.resultTtlHours
		});
		const canaryFps = new Set(canaries.map((state) => state.fp));
		for (const canary of canaries) if (store.getRaw(canary.fp)) dueFps.add(canary.fp);
		const testStates = uniqueStates([...states].filter((state) => dueFps.has(state.fp)));
		const l0Input = [];
		for (const state of testStates) {
			const proxy = store.getRaw(state.fp);
			if (proxy) l0Input.push({
				fp: state.fp,
				proxy
			});
		}
		const applyStaticFailure = (state, error) => {
			const failStreak = state.failStreak + 1;
			store.update(state.fp, {
				lastTest: now,
				testCnt: state.testCnt + 1,
				failStreak,
				lastStage: "l0",
				lastError: error,
				nextTest: now + nextInterval(failStreak, successRate(state), random)
			});
		};
		const prepareMs = Math.round(performance.now() - started);
		const l0Started = performance.now();
		const l0 = config.incremental.l0.enabled ? await l0Filter(l0Input, { concurrency: config.incremental.l0.concurrency }) : {
			accepted: l0Input,
			rejected: []
		};
		const l0Ms = Math.round(performance.now() - l0Started);
		for (const rejected of l0.rejected) {
			const state = store.get(rejected.fp);
			if (state) applyStaticFailure(state, rejected.reason);
		}
		const l1Mode = config.incremental.l1.mode;
		const l1Started = performance.now();
		const pendingFailures = /* @__PURE__ */ new Map();
		const l1 = l1Mode === "off" ? {
			next: l0.accepted,
			outcomes: []
		} : await l1Filter(l0.accepted, {
			timeoutMs: config.incremental.l1.timeoutMs,
			concurrency: config.incremental.l1.concurrency,
			signal: options.signal,
			connect: deps.connect
		});
		const l1Ms = Math.round(performance.now() - l1Started);
		let l1Passed = 0;
		let l1Failed = 0;
		let udpSkipped = 0;
		for (const outcome of l1.outcomes) if (outcome.skipped) udpSkipped++;
		else if (outcome.ok) l1Passed++;
		else {
			l1Failed++;
			if (l1Mode === "strict") pendingFailures.set(outcome.fp, {
				fp: outcome.fp,
				stage: "l1",
				error: outcome.error ?? "L1 TCP 失败"
			});
		}
		const l2Started = performance.now();
		const l1NextFps = new Set(l1.next.map((item) => item.fp));
		const l2Source = l1Mode === "advisory" ? [...l0.accepted].sort((a, b) => Number(l1NextFps.has(b.fp)) - Number(l1NextFps.has(a.fp))) : l1.next;
		const l2Items = l2Source.map((item) => ({
			fp: item.fp,
			proxy: item.proxy,
			canary: canaryFps.has(item.fp)
		}));
		const proxyByFp = new Map(l2Source.map((item) => [item.fp, item.proxy]));
		const resolveBinary = () => {
			if (deps.resolveMihomo) return deps.resolveMihomo(config.test);
			return resolveMihomoBinary(config.test, { deps: deps.mihomo });
		};
		const runTcp = async (items, timeoutMs = config.incremental.l2.timeoutMs) => {
			const results = await (deps.tcpTest ?? testWithTcp)(items.map((item) => item.proxy), {
				timeout: timeoutMs,
				concurrency: config.incremental.l2.instances * config.incremental.l2.concurrency,
				signal: options.signal
			});
			return items.map((item, index) => resultToOutcome(item.fp, results[index] ?? {
				ok: false,
				error: "TCP 未返回结果"
			}));
		};
		let engine = "mihomo";
		let l2Outcomes = [];
		const testDns = toMihomoDns(config.incremental.l2.dns);
		const binary = config.test.engine === "tcp" ? null : resolveBinary();
		if (l2Items.length > 0 && (config.test.engine === "tcp" || !config.incremental.l2.enabled || !binary)) {
			engine = "tcp";
			if (!binary && config.test.engine !== "tcp") require_logger.logger.warn("[incremental] 未找到 mihomo，L2 降级为 TCP");
			l2Outcomes = await runTcp(l2Items);
		} else if (l2Items.length > 0 && binary) try {
			l2Outcomes = await l2Test(l2Items, {
				mihomoPath: binary.binary,
				url: config.incremental.l2.url,
				timeoutMs: config.incremental.l2.timeoutMs,
				concurrency: config.incremental.l2.concurrency,
				instances: config.incremental.l2.instances,
				batchSize: config.incremental.l2.batchSize,
				groupDelay: config.incremental.l2.groupDelay,
				groupDelayTimeoutMs: config.incremental.l2.groupDelayTimeoutMs,
				groupDelayFallback: config.incremental.l2.groupDelayFallback,
				unifiedDelay: config.incremental.l2.unifiedDelay,
				logLevel: config.incremental.l2.logLevel,
				dns: testDns,
				signal: options.signal,
				deps: deps.mihomo
			}, { test: deps.l2Test });
		} catch (error) {
			require_logger.logger.warn(`[incremental] mihomo 测试失败，L2 降级为 TCP: ${error.message}`);
			engine = "tcp";
			l2Outcomes = await runTcp(l2Items);
		}
		const verdict = canaryVerdict(l2Outcomes.filter((outcome) => canaryFps.has(outcome.fp)), config.incremental.guard.canaryFailThreshold);
		if (!verdict.environmentOk) require_logger.logger.warn(`[incremental] 金丝雀失败率 ${(verdict.failureRate * 100).toFixed(1)}%，丢弃本轮网络失败记录`);
		const hotFailed = l2Outcomes.filter((outcome) => {
			if (outcome.ok || outcome.skipped || canaryFps.has(outcome.fp)) return false;
			const state = store.get(outcome.fp);
			return state !== void 0 && state.failStreak === 0 && successRate(state) >= .8;
		});
		if (hotFailed.length > 0 && verdict.environmentOk && config.incremental.guard.retryTimeoutMs > 0 && options.signal?.aborted !== true) {
			const retryItems = [];
			for (const outcome of hotFailed) {
				const proxy = proxyByFp.get(outcome.fp);
				if (proxy) retryItems.push({
					fp: outcome.fp,
					proxy
				});
			}
			if (retryItems.length > 0) {
				const retryOutcomes = engine === "mihomo" && binary ? await l2Test(retryItems, {
					mihomoPath: binary.binary,
					url: config.incremental.l2.url,
					timeoutMs: config.incremental.guard.retryTimeoutMs,
					concurrency: config.incremental.l2.concurrency,
					instances: config.incremental.l2.instances,
					batchSize: config.incremental.l2.batchSize,
					groupDelay: config.incremental.l2.groupDelay,
					groupDelayTimeoutMs: config.incremental.l2.groupDelayTimeoutMs,
					groupDelayFallback: config.incremental.l2.groupDelayFallback,
					unifiedDelay: config.incremental.l2.unifiedDelay,
					logLevel: config.incremental.l2.logLevel,
					dns: testDns,
					signal: options.signal,
					deps: deps.mihomo
				}, { test: deps.l2Test }) : await runTcp(retryItems, config.incremental.guard.retryTimeoutMs);
				const retryFps = new Set(retryItems.map((item) => item.fp));
				l2Outcomes = [...l2Outcomes.filter((outcome) => !retryFps.has(outcome.fp)), ...retryOutcomes];
			}
		}
		const l2Ms = Math.round(performance.now() - l2Started);
		const applySuccess = (fp, latency) => {
			const state = store.get(fp);
			if (!state) return;
			const nextRate = (state.okCnt + 1) / (state.testCnt + 1);
			store.update(fp, {
				lastTest: now,
				lastOk: now,
				testCnt: state.testCnt + 1,
				okCnt: state.okCnt + 1,
				failStreak: 0,
				delayEwma: ewma(state.delayEwma, latency),
				lastStage: "l2",
				lastError: void 0,
				nextTest: now + nextInterval(0, nextRate, random)
			});
		};
		const applyNetworkFailure = (failure) => {
			const state = store.get(failure.fp);
			if (!state) return;
			const failStreak = state.failStreak + 1;
			store.update(failure.fp, {
				lastTest: now,
				testCnt: state.testCnt + 1,
				failStreak,
				lastStage: failure.stage,
				lastError: failure.error,
				nextTest: now + nextInterval(failStreak, successRate(state), random)
			});
		};
		const applySkipped = (fp, error) => {
			const state = store.get(fp);
			if (!state) return;
			store.update(fp, {
				lastTest: now,
				lastStage: "l2",
				lastError: error,
				nextTest: now + nextInterval(state.failStreak, successRate(state), random)
			});
		};
		for (const outcome of l2Outcomes) if (outcome.ok && outcome.latency !== void 0) applySuccess(outcome.fp, outcome.latency);
		else if (outcome.skipped) applySkipped(outcome.fp, outcome.error ?? "引擎无法测试此节点");
		else pendingFailures.set(outcome.fp, {
			fp: outcome.fp,
			stage: "l2",
			error: outcome.error ?? "L2 延迟测试失败"
		});
		if (verdict.environmentOk) for (const failure of pendingFailures.values()) applyNetworkFailure(failure);
		const seen = new Set(deduped.items.map((item) => item.fp));
		let goneDeleted = 0;
		if (options.limit === void 0) {
			const gone = [...store.all()].filter((state) => !seen.has(state.fp) && now - state.lastSeen > config.incremental.scheduler.goneAfterDays * 86400).map((state) => state.fp);
			goneDeleted = gone.length;
			store.deleteMany(gone);
		}
		const persistStarted = performance.now();
		const sampledFps = new Set(sampled.map((state) => state.fp));
		const sampledOutcomes = [];
		for (const outcome of l2Outcomes) if (sampledFps.has(outcome.fp)) sampledOutcomes.push(outcome);
		for (const failure of pendingFailures.values()) if (sampledFps.has(failure.fp)) sampledOutcomes.push({ ok: false });
		const driftResult = nextDriftState(baseRatio, sampledOutcomes, config.incremental.guard.driftFailureThreshold, now);
		await saveDriftState(storeDir, driftResult);
		await store.flush();
		const exported = await exportAvailable(store, {
			dir: outputDir,
			now,
			resultTtlHours: config.incremental.scheduler.resultTtlHours,
			scoreProfile: config.incremental.scoring.profile,
			bypass
		});
		let tested;
		if (options.writeTested) tested = (await writeTestedSnapshot({
			dir: options.testedDir ?? node_path.default.join(sourceOutput, "tested"),
			source,
			epoch: options.epoch,
			now,
			resultTtlHours: config.incremental.scheduler.resultTtlHours,
			config,
			engine,
			requestedEngine: config.test.engine,
			testUrl: config.incremental.l2.url,
			timeoutMs: config.incremental.l2.timeoutMs,
			concurrency: config.incremental.l2.concurrency,
			force: options.force,
			nodpFiles: read.entries,
			nodpMeta,
			store,
			availableFile: node_path.default.join(outputDir, "available.json"),
			availableNodes: new Map(exported.nodes.map((node) => [node.fp, node])),
			availableFps: new Set(exported.nodes.map((node) => node.fp)),
			skippedFps: new Set(l2Outcomes.filter((outcome) => outcome.skipped).map((outcome) => outcome.fp)),
			signal: options.signal
		})).summary;
		const persistExportMs = Math.round(performance.now() - persistStarted);
		const l2Ok = l2Outcomes.filter((outcome) => outcome.ok).length;
		const l2Skipped = l2Outcomes.filter((outcome) => outcome.skipped).length;
		const elapsedMs = Math.round(performance.now() - started);
		const summary = {
			source,
			inputDir,
			storeDir,
			outputDir,
			now,
			files: read.files,
			parsed: read.total,
			deduped: deduped.items.length,
			duplicates: deduped.duplicates,
			due: due.length,
			sampled: sampled.length,
			canaries: canaryFps.size,
			environmentOk: verdict.environmentOk,
			driftEscalated: driftResult.escalated,
			full,
			l0: {
				input: l0Input.length,
				accepted: l0.accepted.length,
				rejected: l0.rejected.length
			},
			l1: {
				input: l1Mode === "off" ? 0 : l0.accepted.length,
				passed: l1Passed,
				failed: l1Failed,
				udpSkipped,
				mode: l1Mode
			},
			l2: {
				input: l2Items.length,
				ok: l2Ok,
				failed: l2Outcomes.length - l2Ok - l2Skipped,
				skipped: l2Skipped,
				engine
			},
			exported: exported.count,
			goneDeleted,
			elapsedMs,
			timingsMs: {
				prepare: prepareMs,
				l0: l0Ms,
				l1: l1Ms,
				l2: l2Ms,
				persistExport: persistExportMs,
				total: elapsedMs
			},
			...tested ? { tested } : {}
		};
		require_logger.logger.info(`[incremental] ${source}: 文件 ${summary.files}，解析 ${summary.parsed}，去重 ${summary.deduped}（重复 ${summary.duplicates}）；到期 ${summary.due}，抽样 ${summary.sampled}，金丝雀 ${summary.canaries}`);
		require_logger.logger.info(`[incremental] L0 ${summary.l0.accepted}/${summary.l0.input}，L1(${summary.l1.mode}) 通过 ${summary.l1.passed} 失败 ${summary.l1.failed} UDP ${summary.l1.udpSkipped}，L2 ${engine} 可用 ${summary.l2.ok}/${summary.l2.input}，导出 ${summary.exported}，耗时 ${summary.elapsedMs}ms (prepare ${summary.timingsMs.prepare}ms, L0 ${summary.timingsMs.l0}ms, L1 ${summary.timingsMs.l1}ms, L2 ${summary.timingsMs.l2}ms, persist/export ${summary.timingsMs.persistExport}ms)`);
		return summary;
	} finally {
		await lock?.release();
	}
}
// src/incremental/test.ts
function applyOverrides(config, options) {
	const test = {
		...config.test,
		...options.engine !== void 0 ? { engine: options.engine } : {}
	};
	const l2 = {
		...config.incremental.l2,
		...options.concurrency !== void 0 ? { concurrency: options.concurrency } : {},
		...options.timeout !== void 0 ? { timeoutMs: options.timeout } : {}
	};
	return {
		...config,
		test,
		incremental: {
			...config.incremental,
			l2
		}
	};
}
/**
* Stage 3 的新入口：用增量 L0-L2 结果生成 tested 快照。
* 保留旧 `testProxies` 的返回结构，供 pipeline / CFW 调用方复用。
*/
async function runIncrementalTest(options) {
	const summary = await runIncremental({
		configObject: applyOverrides(options.config, options),
		source: options.source,
		force: options.force,
		epoch: options.epoch,
		writeTested: true,
		lock: options.lock,
		now: options.now,
		signal: options.signal,
		deps: options.deps
	});
	return summary.tested ?? {
		engine: summary.l2.engine,
		files: []
	};
}
Object.defineProperty(exports, "BaseNodeStore", {
	enumerable: true,
	get: function() {
		return BaseNodeStore;
	}
});
Object.defineProperty(exports, "DEFAULT_SCORE_PROFILE", {
	enumerable: true,
	get: function() {
		return DEFAULT_SCORE_PROFILE;
	}
});
Object.defineProperty(exports, "DEFAULT_SOURCE_ID", {
	enumerable: true,
	get: function() {
		return DEFAULT_SOURCE_ID;
	}
});
Object.defineProperty(exports, "JsonNodeStore", {
	enumerable: true,
	get: function() {
		return JsonNodeStore;
	}
});
Object.defineProperty(exports, "MIHOMO_TEST_CONFIG", {
	enumerable: true,
	get: function() {
		return MIHOMO_TEST_CONFIG;
	}
});
Object.defineProperty(exports, "NODP_META_FILE", {
	enumerable: true,
	get: function() {
		return NODP_META_FILE;
	}
});
Object.defineProperty(exports, "SCORE_VERSION", {
	enumerable: true,
	get: function() {
		return SCORE_VERSION;
	}
});
Object.defineProperty(exports, "StoreLockTimeoutError", {
	enumerable: true,
	get: function() {
		return StoreLockTimeoutError;
	}
});
Object.defineProperty(exports, "canaryVerdict", {
	enumerable: true,
	get: function() {
		return canaryVerdict;
	}
});
Object.defineProperty(exports, "classify", {
	enumerable: true,
	get: function() {
		return classify;
	}
});
Object.defineProperty(exports, "cleanFiles", {
	enumerable: true,
	get: function() {
		return cleanFiles;
	}
});
Object.defineProperty(exports, "countLegacyPrecheck", {
	enumerable: true,
	get: function() {
		return countLegacyPrecheck;
	}
});
Object.defineProperty(exports, "dedupeByFingerprint", {
	enumerable: true,
	get: function() {
		return dedupeByFingerprint;
	}
});
Object.defineProperty(exports, "ewma", {
	enumerable: true,
	get: function() {
		return ewma;
	}
});
Object.defineProperty(exports, "exportAvailable", {
	enumerable: true,
	get: function() {
		return exportAvailable;
	}
});
Object.defineProperty(exports, "fingerprint", {
	enumerable: true,
	get: function() {
		return fingerprint;
	}
});
Object.defineProperty(exports, "hashFile", {
	enumerable: true,
	get: function() {
		return hashFile;
	}
});
Object.defineProperty(exports, "isBlockedAddress", {
	enumerable: true,
	get: function() {
		return isBlockedAddress;
	}
});
Object.defineProperty(exports, "l0Filter", {
	enumerable: true,
	get: function() {
		return l0Filter;
	}
});
Object.defineProperty(exports, "l1Filter", {
	enumerable: true,
	get: function() {
		return l1Filter;
	}
});
Object.defineProperty(exports, "l2Test", {
	enumerable: true,
	get: function() {
		return l2Test;
	}
});
Object.defineProperty(exports, "latencyConfidence", {
	enumerable: true,
	get: function() {
		return latencyConfidence;
	}
});
Object.defineProperty(exports, "listFiles", {
	enumerable: true,
	get: function() {
		return listFiles;
	}
});
Object.defineProperty(exports, "loadProvidersFile", {
	enumerable: true,
	get: function() {
		return loadProvidersFile;
	}
});
Object.defineProperty(exports, "looksLikeClashYaml", {
	enumerable: true,
	get: function() {
		return looksLikeClashYaml;
	}
});
Object.defineProperty(exports, "nextInterval", {
	enumerable: true,
	get: function() {
		return nextInterval;
	}
});
Object.defineProperty(exports, "nextTestAt", {
	enumerable: true,
	get: function() {
		return nextTestAt;
	}
});
Object.defineProperty(exports, "parseClashYaml", {
	enumerable: true,
	get: function() {
		return parseClashYaml;
	}
});
Object.defineProperty(exports, "parseClashYamlReport", {
	enumerable: true,
	get: function() {
		return parseClashYamlReport;
	}
});
Object.defineProperty(exports, "pickCanaries", {
	enumerable: true,
	get: function() {
		return pickCanaries;
	}
});
Object.defineProperty(exports, "planDownloads", {
	enumerable: true,
	get: function() {
		return planDownloads;
	}
});
Object.defineProperty(exports, "providersHash", {
	enumerable: true,
	get: function() {
		return providersHash;
	}
});
Object.defineProperty(exports, "readNodpDir", {
	enumerable: true,
	get: function() {
		return readNodpDir;
	}
});
Object.defineProperty(exports, "readNodpMeta", {
	enumerable: true,
	get: function() {
		return readNodpMeta;
	}
});
Object.defineProperty(exports, "readTestedManifest", {
	enumerable: true,
	get: function() {
		return readTestedManifest;
	}
});
Object.defineProperty(exports, "resolveMihomoBinary", {
	enumerable: true,
	get: function() {
		return resolveMihomoBinary;
	}
});
Object.defineProperty(exports, "resolveProviderSource", {
	enumerable: true,
	get: function() {
		return resolveProviderSource;
	}
});
Object.defineProperty(exports, "runIncremental", {
	enumerable: true,
	get: function() {
		return runIncremental;
	}
});
Object.defineProperty(exports, "runIncrementalTest", {
	enumerable: true,
	get: function() {
		return runIncrementalTest;
	}
});
Object.defineProperty(exports, "sanitizeFileName", {
	enumerable: true,
	get: function() {
		return sanitizeFileName;
	}
});
Object.defineProperty(exports, "scoreNode", {
	enumerable: true,
	get: function() {
		return scoreNode;
	}
});
Object.defineProperty(exports, "selectDue", {
	enumerable: true,
	get: function() {
		return selectDue;
	}
});
Object.defineProperty(exports, "stableStringify", {
	enumerable: true,
	get: function() {
		return stableStringify;
	}
});
Object.defineProperty(exports, "successRate", {
	enumerable: true,
	get: function() {
		return successRate;
	}
});
Object.defineProperty(exports, "testConfigHash", {
	enumerable: true,
	get: function() {
		return testConfigHash;
	}
});
Object.defineProperty(exports, "testWithMihomo", {
	enumerable: true,
	get: function() {
		return testWithMihomo;
	}
});
Object.defineProperty(exports, "testWithTcp", {
	enumerable: true,
	get: function() {
		return testWithTcp;
	}
});
Object.defineProperty(exports, "toYaml", {
	enumerable: true,
	get: function() {
		return toYaml;
	}
});
Object.defineProperty(exports, "writeFileAtomic", {
	enumerable: true,
	get: function() {
		return writeFileAtomic;
	}
});
Object.defineProperty(exports, "writeNodpMeta", {
	enumerable: true,
	get: function() {
		return writeNodpMeta;
	}
});
Object.defineProperty(exports, "writeProxyFile", {
	enumerable: true,
	get: function() {
		return writeProxyFile;
	}
});
Object.defineProperty(exports, "writeTestedManifest", {
	enumerable: true,
	get: function() {
		return writeTestedManifest;
	}
});
Object.defineProperty(exports, "writeTestedSnapshot", {
	enumerable: true,
	get: function() {
		return writeTestedSnapshot;
	}
});
