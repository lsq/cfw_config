import type { NodeState } from '../types';

export const HOUR_SECONDS = 3600;

export function successRate(state: Pick<NodeState, 'okCnt' | 'testCnt'>): number {
  return state.testCnt > 0 ? state.okCnt / state.testCnt : 0;
}

export type NodeKind = 'NEW' | 'HOT' | 'WARM' | 'COLD' | 'DEAD' | 'GONE';

/**
 * 复测间隔（秒）。failStreak 越高退避越久，HOT 节点 1~2 小时，DEAD 上限 7 天。
 * random 可注入，抖动范围固定 ±20%。
 */
export function nextInterval(
  failStreak: number,
  successRateValue: number,
  random: () => number = Math.random
): number {
  const H = HOUR_SECONDS;
  let base: number;
  if (failStreak === 0) {
    base = successRateValue >= 0.8 ? H : 4 * H;
  } else if (failStreak < 3) {
    base = 6 * H;
  } else {
    base = Math.min(24 * H * 2 ** (failStreak - 3), 7 * 86400);
  }
  const jitter = 0.8 + random() * 0.4;
  return Math.round(base * jitter);
}

export function nextTestAt(
  now: number,
  failStreak: number,
  successRateValue: number,
  random: () => number = Math.random
): number {
  return now + nextInterval(failStreak, successRateValue, random);
}

export function classify(
  state: NodeState,
  options: { now?: number; goneAfterDays?: number } = {}
): NodeKind {
  if (state.lastTest === null) return 'NEW';
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const goneAfterDays = options.goneAfterDays ?? 7;
  if (now - state.lastSeen > goneAfterDays * 86400) return 'GONE';
  if (state.failStreak >= 3) return 'DEAD';
  if (state.failStreak > 0) return 'COLD';
  return successRate(state) >= 0.8 ? 'HOT' : 'WARM';
}
