import type { NodeState } from '../types';
import { successRate } from '../scheduler/interval';

export type ScoreProfile = 'latency' | 'balanced' | 'speed';

export const DEFAULT_SCORE_PROFILE: ScoreProfile = 'latency';
export const SCORE_VERSION = 2;

export interface ScoreContext {
  /** 导出/排序时间（Unix 秒）；省略时不计算 lastOk 新鲜度衰减。 */
  now?: number;
  /** 结果 TTL，用于 lastOk 新鲜度衰减；默认 12 小时。 */
  resultTtlHours?: number;
}

export const ewma = (
  previous: number | null,
  current: number,
  alpha = 0.3
): number => (previous === null ? current : alpha * current + (1 - alpha) * previous);

export function delayScore(delay: number | null): number {
  if (delay === null || !Number.isFinite(delay) || delay <= 0) return 0;
  return Math.max(0, Math.min(1, 1 - delay / 5000));
}

export function speedScore(speed: number | null): number {
  // L3 未实现；没有速度数据时取中位数，仅 balanced 档使用。
  if (speed === null || !Number.isFinite(speed) || speed <= 0) return 0.5;
  return Math.max(0, Math.min(1, speed / 10_000_000));
}

/**
 * 旧延迟的置信度：
 * - failStreak 0/1/2/>=3 -> 1 / 0.5 / 0.2 / 0；
 * - 提供 now 时再乘 lastOk 新鲜度，旧结果越接近 TTL 上限，延迟分权重越低；
 * - 成功一次后 failStreak 归零，置信度恢复。
 */
export function latencyConfidence(
  state: Pick<NodeState, 'failStreak' | 'lastOk'>,
  context: ScoreContext = {}
): number {
  const streakFactor =
    state.failStreak >= 3
      ? 0
      : state.failStreak === 2
        ? 0.2
        : state.failStreak === 1
          ? 0.5
          : 1;
  if (state.lastOk === null) return 0;
  if (context.now === undefined) return streakFactor;
  const ttl = (context.resultTtlHours ?? 12) * 3600;
  if (ttl <= 0) return 0;
  const freshness = Math.max(
    0,
    Math.min(1, 1 - (context.now - state.lastOk) / ttl)
  );
  return streakFactor * freshness;
}

/**
 * 综合评分：
 * - latency：L2 默认，缺失速度时对 stability/delay 权重重归一化；
 * - balanced：stability 0.4 + speed 0.3 + delay 0.3，速度缺失取 0.5；
 * - speed：L3 档，速度缺失时回退 latency，避免没有带宽数据时被中性分稀释。
 */
export function scoreNode(
  state: NodeState,
  profile: ScoreProfile = DEFAULT_SCORE_PROFILE,
  context: ScoreContext = {}
): number {
  const stability = successRate(state);
  const delay =
    delayScore(state.delayEwma) * latencyConfidence(state, context);
  if (
    profile === 'latency' ||
    (profile === 'speed' && state.speedEwma === null)
  ) {
    return (stability * 0.4 + delay * 0.3) / 0.7;
  }
  const speed = speedScore(state.speedEwma);
  if (profile === 'speed') {
    return stability * 0.2 + speed * 0.5 + delay * 0.3;
  }
  return stability * 0.4 + speed * 0.3 + delay * 0.3;
}
