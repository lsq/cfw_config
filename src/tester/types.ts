export interface TestResult {
  ok: boolean;
  /** 毫秒 */
  latency?: number;
  error?: string;
  /** 该引擎无法测试此节点（如 TCP 引擎遇到 UDP 协议） */
  skipped?: boolean;
  /** provider 配置为 skipTest，未经测速直接保留 */
  bypassed?: boolean;
  bypassReason?: string;
}

export type Engine = 'mihomo' | 'tcp';
