export interface FetchTextOptions {
  /** 毫秒，覆盖整个请求（含读取响应体） */
  timeout?: number;
  headers?: Record<string, string>;
  /** 测试时注入 */
  fetchImpl?: typeof fetch;
}
export interface FetchTextResult {
  url: string;
  status: number;
  ok: boolean;
  text: string;
  /** 从发起请求到读完响应体的耗时（毫秒） */
  ms: number;
}
/** 供同进程请求去重使用：不同 fetch 实现得到不同 id。 */
export declare function getFetchImplId(f?: typeof fetch): number;
export declare function fetchText(url: string, options?: FetchTextOptions): Promise<FetchTextResult>;
export declare function describeError(e: unknown): string;