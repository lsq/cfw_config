import type { NodeState, SelectDueResult } from '../types';

export interface SelectDueOptions {
  now: number;
  sampleRatio: number;
  random?: () => number;
  /** 忽略 nextTest，全量校准 */
  full?: boolean;
}

/** 只要有 nextTest 就能参与到期筛选；节点与 GitHub 代理共用同一套调度。 */
export interface DueCandidate {
  nextTest: number;
}

export interface GenericSelectDueResult<T> {
  due: T[];
  sampled: T[];
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * 选出本轮待测集合：所有到期项 + 未到期项中按比例随机抽样的漂移检测项。
 * 到期项不会再进入抽样集合。
 * 泛型版本：`src/middleware/github-proxy` 的代理状态也复用它。
 */
export function selectDueItems<T extends DueCandidate>(
  items: Iterable<T>,
  options: SelectDueOptions
): GenericSelectDueResult<T> {
  const all = [...items];
  if (options.full) return { due: all, sampled: [] };

  const due: T[] = [];
  const notDue: T[] = [];
  for (const item of all) {
    if (item.nextTest <= options.now) due.push(item);
    else notDue.push(item);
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

/**
 * 选出本轮待测集合：所有到期节点 + 未到期节点中按比例随机抽样的漂移检测节点。
 * 到期节点不会再进入抽样集合。
 */
export function selectDue(
  states: Iterable<NodeState>,
  options: SelectDueOptions
): SelectDueResult {
  return selectDueItems(states, options);
}
