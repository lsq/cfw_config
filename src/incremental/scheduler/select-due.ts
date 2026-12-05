import type { NodeState, SelectDueResult } from '../types';

export interface SelectDueOptions {
  now: number;
  sampleRatio: number;
  random?: () => number;
  /** 忽略 nextTest，全量校准 */
  full?: boolean;
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

/**
 * 选出本轮待测集合：所有到期节点 + 未到期节点中按比例随机抽样的漂移检测节点。
 * 到期节点不会再进入抽样集合。
 */
export function selectDue(
  states: Iterable<NodeState>,
  options: SelectDueOptions
): SelectDueResult {
  const all = [...states];
  if (options.full) return { due: all, sampled: [] };

  const due: NodeState[] = [];
  const notDue: NodeState[] = [];
  for (const state of all) {
    if (state.nextTest <= options.now) due.push(state);
    else notDue.push(state);
  }

  const ratio = Math.max(0, Math.min(1, options.sampleRatio));
  const sampleCount = Math.min(
    notDue.length,
    Math.floor(notDue.length * ratio)
  );
  const sampled =
    sampleCount > 0
      ? shuffle(notDue, options.random ?? Math.random).slice(0, sampleCount)
      : [];
  return { due, sampled };
}
