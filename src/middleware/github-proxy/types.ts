/** 适配器统一输出 */
export interface ProxyCandidate {
  /** 原始值（可能是裸域名），未规范化 */
  url: string;
  /** 来源 provider 名称 */
  source: string;
  /** API 自己标记的状态；没有状态字段时为 undefined */
  apiStatus?: 'ok' | 'failed';
  /** API 自己测的延迟（对方服务器视角），只用于预过滤/兜底排序，不参与最终排序 */
  apiLatency?: number;
}

/** 规范化、合并之后 */
export interface MergedCandidate {
  url: string;
  sources: string[];
  apiStatus?: 'ok' | 'failed';
  apiLatency?: number;
}

export interface RankedProxy {
  url: string;
  /** 本机实测延迟（毫秒）；fallback 项固定为 0 */
  latency: number;
  /** 首个来源 */
  source: string;
  sources: string[];
  /** 来自 githubProxy.yaml 的 fallback，不是实测结果，不写缓存 */
  fallback?: boolean;
}
