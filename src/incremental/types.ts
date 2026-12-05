import type { ClashProxy } from '../types';
import type { TestSummary } from '../tester';

/** 增量测速的节点状态。时间戳统一为 Unix 秒。 */
export interface NodeState {
  fp: string;
  server: string;
  type: string;
  firstSeen: number;
  lastSeen: number;
  lastTest: number | null;
  lastOk: number | null;
  testCnt: number;
  okCnt: number;
  failStreak: number;
  delayEwma: number | null;
  speedEwma: number | null;
  nextTest: number;
  lastStage?: 'l0' | 'l1' | 'l2';
  lastError?: string;
}

export interface StoreItem {
  fp: string;
  raw: ClashProxy;
}

export interface NodeStore {
  load(): Promise<void>;
  get(fp: string): NodeState | undefined;
  all(): IterableIterator<NodeState>;
  getRaw(fp: string): ClashProxy | undefined;
  upsertMany(items: readonly StoreItem[], now: number): void;
  update(fp: string, patch: Partial<NodeState>): void;
  deleteMany(fps: readonly string[]): void;
  flush(): Promise<void>;
}

export interface L0Rejected {
  fp: string;
  name: string;
  reason: string;
}

export interface L0Accepted {
  fp: string;
  proxy: ClashProxy;
}

export interface L0Result {
  accepted: L0Accepted[];
  rejected: L0Rejected[];
}

export interface L1Item {
  fp: string;
  proxy: ClashProxy;
}

export interface L1Outcome {
  fp: string;
  ok: boolean;
  latency?: number;
  error?: string;
  /** UDP 协议跳过 L1，直接进入 L2 */
  skipped?: boolean;
}

export interface L1Result {
  /** 进入 L2 的节点：TCP 通过 + UDP 跳过 */
  next: L1Item[];
  outcomes: L1Outcome[];
}

export interface L2Item {
  fp: string;
  proxy: ClashProxy;
  canary?: boolean;
}

export interface L2Outcome {
  fp: string;
  ok: boolean;
  latency?: number;
  error?: string;
  skipped?: boolean;
}

export interface SelectDueResult {
  due: NodeState[];
  sampled: NodeState[];
}

export interface IncrementalSummary {
  source: string;
  inputDir: string;
  storeDir: string;
  outputDir: string;
  now: number;
  files: number;
  parsed: number;
  deduped: number;
  duplicates: number;
  due: number;
  sampled: number;
  canaries: number;
  environmentOk: boolean;
  driftEscalated: boolean;
  full: boolean;
  l0: { input: number; accepted: number; rejected: number };
  l1: {
    input: number;
    passed: number;
    failed: number;
    udpSkipped: number;
    mode: 'off' | 'advisory' | 'strict';
  };
  l2: {
    input: number;
    ok: number;
    failed: number;
    skipped: number;
    engine: 'mihomo' | 'tcp';
  };
  exported: number;
  goneDeleted: number;
  elapsedMs: number;
  timingsMs: {
    prepare: number;
    l0: number;
    l1: number;
    l2: number;
    persistExport: number;
    total: number;
  };
  /** 写入 tested 快照后的文件摘要；未写 tested 时为空。 */
  tested?: TestSummary;
}
