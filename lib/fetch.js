Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_single_flight = require("./single-flight.js");
// src/utils/fetch.ts
const implIds = /* @__PURE__ */ new WeakMap();
let nextImplId = 1;
function implId(f) {
	let id = implIds.get(f);
	if (id === void 0) {
		id = nextImplId++;
		implIds.set(f, id);
	}
	return id;
}
/** 供同进程请求去重使用：不同 fetch 实现得到不同 id。 */
function getFetchImplId(f = fetch) {
	return implId(f);
}
function headerKey(headers) {
	return Object.entries(headers).map(([k, v]) => `${k.toLowerCase()}:${v}`).sort().join("\n");
}
function requestKey(url, timeout, headers, f) {
	return `${implId(f)}\n${timeout}\n${headerKey(headers)}\n${url}`;
}
async function doFetchText(url, timeout, headers, f) {
	const start = performance.now();
	const res = await f(url, {
		signal: AbortSignal.timeout(timeout),
		redirect: "follow",
		headers
	});
	const text = await res.text();
	return {
		url,
		status: res.status,
		ok: res.ok,
		text,
		ms: Math.round(performance.now() - start)
	};
}
function fetchText(url, options = {}) {
	const f = options.fetchImpl ?? fetch;
	const timeout = options.timeout ?? 15e3;
	const headers = {
		"user-agent": "clash-aggregator/0.1",
		...options.headers
	};
	const key = requestKey(url, timeout, headers, f);
	return require_single_flight.singleFlight(key, () => doFetchText(url, timeout, headers, f));
}
function describeError(e) {
	if (e instanceof Error) {
		if (e.name === "TimeoutError" || e.name === "AbortError") return "timeout";
		const code = e.cause?.code;
		return code ? `${e.message} (${code})` : e.message;
	}
	return String(e);
}
exports.describeError = describeError;
exports.fetchText = fetchText;
exports.getFetchImplId = getFetchImplId;
