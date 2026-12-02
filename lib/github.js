Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
// src/utils/github.ts
/**
* GitHub 地址识别与还原。
* 下载器用它把 `https://gh-proxy.com/raw.githubusercontent.com/...` 之类带代理前缀的地址
* 还原成原始 GitHub 地址，再套用测速最快的代理。
*/
const GITHUB_HOSTS = /* @__PURE__ */ new Set([
	"github.com",
	"raw.githubusercontent.com",
	"gist.githubusercontent.com",
	"objects.githubusercontent.com",
	"codeload.github.com"
]);
const EMBEDDED_RE = /(?:^|\/)(?:https?:\/{1,2})?(raw\.githubusercontent\.com|gist\.githubusercontent\.com|objects\.githubusercontent\.com|codeload\.github\.com|github\.com)\/(.*)$/i;
/** `https://github.com/o/r/blob/ref/path` → `https://raw.githubusercontent.com/o/r/ref/path`；不是 blob 链接返回 null。 */
function blobToRaw(url) {
	const m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^?#]+)/i.exec(url);
	if (!m) return null;
	return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
}
function resolveSource(url) {
	let u;
	try {
		u = new URL(url);
	} catch {
		return {
			kind: "other",
			url
		};
	}
	if (GITHUB_HOSTS.has(u.hostname.toLowerCase())) return {
		kind: "github",
		url: blobToRaw(url) ?? url
	};
	const rest = u.pathname + u.search + u.hash;
	const m = EMBEDDED_RE.exec(rest);
	if (m) {
		const restored = `https://${m[1].toLowerCase()}/${m[2]}`;
		return {
			kind: "github",
			url: blobToRaw(restored) ?? restored
		};
	}
	return {
		kind: "other",
		url
	};
}
/** 前缀拼接：`{proxy}/https://raw.githubusercontent.com/...` */
function applyProxy(proxyUrl, githubUrl) {
	return `${proxyUrl.replace(/\/+$/, "")}/${githubUrl}`;
}
exports.applyProxy = applyProxy;
exports.blobToRaw = blobToRaw;
exports.resolveSource = resolveSource;
