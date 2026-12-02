import { singleFlight } from './single-flight';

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

const implIds = new WeakMap<typeof fetch, number>();
let nextImplId = 1;

function implId(f: typeof fetch): number {
  let id = implIds.get(f);
  if (id === undefined) {
    id = nextImplId++;
    implIds.set(f, id);
  }
  return id;
}

/** 供同进程请求去重使用：不同 fetch 实现得到不同 id。 */
export function getFetchImplId(f: typeof fetch = fetch): number {
  return implId(f);
}

function headerKey(headers: Record<string, string>): string {
  return Object.entries(headers)
    .map(([k, v]) => `${k.toLowerCase()}:${v}`)
    .sort()
    .join('\n');
}

function requestKey(
  url: string,
  timeout: number,
  headers: Record<string, string>,
  f: typeof fetch
): string {
  return `${implId(f)}\n${timeout}\n${headerKey(headers)}\n${url}`;
}

async function doFetchText(
  url: string,
  timeout: number,
  headers: Record<string, string>,
  f: typeof fetch
): Promise<FetchTextResult> {
  const start = performance.now();
  const res = await f(url, {
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
    headers,
  });
  const text = await res.text();
  return {
    url,
    status: res.status,
    ok: res.ok,
    text,
    ms: Math.round(performance.now() - start),
  };
}

export function fetchText(
  url: string,
  options: FetchTextOptions = {}
): Promise<FetchTextResult> {
  const f = options.fetchImpl ?? fetch;
  const timeout = options.timeout ?? 15_000;
  const headers = { 'user-agent': 'clash-aggregator/0.1', ...options.headers };
  const key = requestKey(url, timeout, headers, f);
  return singleFlight(key, () => doFetchText(url, timeout, headers, f));
}

export function describeError(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'timeout';
    const code = (e as { cause?: { code?: string } }).cause?.code;
    return code ? `${e.message} (${code})` : e.message;
  }
  return String(e);
}
