import type { NodeState } from '../types';
import { successRate } from '../scheduler/interval';
import { DEFAULT_SCORE_PROFILE, scoreNode } from '../scoring/score';

export interface CanaryOptions {
  /** 至少测过多少次才适合做金丝雀 */
  minTests?: number;
  /** 评分时间；传入后按 lastOk 新鲜度衰减旧延迟。 */
  now?: number;
  resultTtlHours?: number;
}

/** 从长期稳定节点中挑金丝雀，按评分降序。 */
export function pickCanaries(
  states: Iterable<NodeState>,
  count: number,
  options: CanaryOptions = {}
): NodeState[] {
  if (count <= 0) return [];
  const minTests = options.minTests ?? 2;
  const candidates = [...states].filter(
    (state) =>
      state.lastOk !== null &&
      state.failStreak === 0 &&
      state.testCnt >= minTests &&
      successRate(state) >= 0.8
  );
  const context = {
    now: options.now,
    resultTtlHours: options.resultTtlHours,
  };
  candidates.sort(
    (a, b) =>
      scoreNode(b, DEFAULT_SCORE_PROFILE, context) -
      scoreNode(a, DEFAULT_SCORE_PROFILE, context)
  );
  return candidates.slice(0, count);
}

export interface CanaryVerdict {
  total: number;
  failed: number;
  failureRate: number;
  environmentOk: boolean;
}

export function canaryVerdict(
  results: readonly { ok: boolean; skipped?: boolean }[],
  threshold: number
): CanaryVerdict {
  const considered = results.filter((result) => !result.skipped);
  const failed = considered.filter((result) => !result.ok).length;
  const total = considered.length;
  const failureRate = total > 0 ? failed / total : 0;
  return {
    total,
    failed,
    failureRate,
    environmentOk: total === 0 || failureRate <= threshold,
  };
}
