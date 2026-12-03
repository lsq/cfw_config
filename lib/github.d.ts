/**
 * GitHub 地址识别与还原。
 * 下载器用它把 `https://gh-proxy.com/raw.githubusercontent.com/...` 之类带代理前缀的地址
 * 还原成原始 GitHub 地址，再套用测速最快的代理。
 */
export type ResolvedSource = {
  kind: 'github';
  url: string;
} | {
  kind: 'other';
  url: string;
};
/** `https://github.com/o/r/blob/ref/path` → `https://raw.githubusercontent.com/o/r/ref/path`；不是 blob 链接返回 null。 */
export declare function blobToRaw(url: string): string | null;
export declare function resolveSource(url: string): ResolvedSource;
/** 前缀拼接：`{proxy}/https://raw.githubusercontent.com/...` */
export declare function applyProxy(proxyUrl: string, githubUrl: string): string;