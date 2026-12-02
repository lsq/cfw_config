/**
 * GitHub 地址识别与还原。
 * 下载器用它把 `https://gh-proxy.com/raw.githubusercontent.com/...` 之类带代理前缀的地址
 * 还原成原始 GitHub 地址，再套用测速最快的代理。
 */

const GITHUB_HOSTS = new Set([
  'github.com',
  'raw.githubusercontent.com',
  'gist.githubusercontent.com',
  'objects.githubusercontent.com',
  'codeload.github.com',
]);

// 在「代理前缀之后」查找内嵌的 GitHub 地址。兼容 `https://`、`https:/`（被服务端折叠）和省略协议三种写法。
const EMBEDDED_RE =
  /(?:^|\/)(?:https?:\/{1,2})?(raw\.githubusercontent\.com|gist\.githubusercontent\.com|objects\.githubusercontent\.com|codeload\.github\.com|github\.com)\/(.*)$/i;

export type ResolvedSource =
  | { kind: 'github'; url: string }
  | { kind: 'other'; url: string };

/** `https://github.com/o/r/blob/ref/path` → `https://raw.githubusercontent.com/o/r/ref/path`；不是 blob 链接返回 null。 */
export function blobToRaw(url: string): string | null {
  const m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^?#]+)/i.exec(url);
  if (!m) return null;
  return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
}

export function resolveSource(url: string): ResolvedSource {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'other', url };
  }

  // 直接是 GitHub 地址
  if (GITHUB_HOSTS.has(u.hostname.toLowerCase())) {
    return { kind: 'github', url: blobToRaw(url) ?? url };
  }

  // 带代理前缀：在「host 之后」的部分里找内嵌的 GitHub 地址
  const rest = u.pathname + u.search + u.hash;
  const m = EMBEDDED_RE.exec(rest);
  if (m) {
    const restored = `https://${m[1]!.toLowerCase()}/${m[2]}`;
    return { kind: 'github', url: blobToRaw(restored) ?? restored };
  }

  return { kind: 'other', url };
}

/** 前缀拼接：`{proxy}/https://raw.githubusercontent.com/...` */
export function applyProxy(proxyUrl: string, githubUrl: string): string {
  return `${proxyUrl.replace(/\/+$/, '')}/${githubUrl}`;
}
