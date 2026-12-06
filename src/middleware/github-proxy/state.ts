import { nextInterval, successRate } from '../../incremental/scheduler/interval';
import {
  latencyConfidence,
  scoreNode,
  SCORE_VERSION,
} from '../../incremental/scoring/score';
import type { MergedCandidate, RankedProxy } from './types';

/** 缓存文件里的代理级持久状态；字段与 incremental 的 NodeState 对齐。 */
export interface ProxyState {
  /** 规范化后的 URL，同时是缓存 key */
  url: string;
  sources: string[];
  firstSeen: number;
  lastSeen: number;
  lastTest: number | null;
  lastOk: number | null;
  testCnt: number;
  okCnt: number;
  failStreak: number;
  /** EWMA 延迟（毫秒） */
  delayEwma: number | null;
  nextTest: number;
  lastError?: string;
}

/** scoreNode 只用到这些字段；ProxyState 不含 speedEwma。 */
type ScoreLike = Parameters<typeof scoreNode>[0];

export interface ProxyScoreContext {
  now: number;
  resultTtlHours: number;
}

export interface ProxySchedulerConfig {
  sampleRatio: number;
  fullRunEveryHours: number;
  goneAfterDays: number;
  resultTtlHours: number;
}

export interface ProxyGuardConfig {
  canaryCount: number;
  canaryFailThreshold: number;
  retryTimeoutMs: number;
}

function toScoreLike(state: ProxyState): ScoreLike {
  return {
    ...state,
    fp: state.url,
    server: state.url,
    type: 'github-proxy',
    speedEwma: null,
  };
}

/** 首次出现的候选：从未测过，立即到期。 */
export function newProxyState(
  candidate: MergedCandidate,
  now: number
): ProxyState {
  return {
    url: candidate.url,
    sources: [...candidate.sources],
    firstSeen: now,
    lastSeen: now,
    lastTest: null,
    lastOk: null,
    testCnt: 0,
    okCnt: 0,
    failStreak: 0,
    delayEwma: null,
    nextTest: 0,
  };
}

/** 每轮刷新来源与 lastSeen；来源列表保持首次顺序并去重。 */
export function touchProxyState(
  state: ProxyState,
  candidate: MergedCandidate,
  now: number
): ProxyState {
  const sources = [...state.sources];
  for (const source of candidate.sources) {
    if (!sources.includes(source)) sources.push(source);
  }
  return { ...state, sources, lastSeen: now };
}

export function applyProxySuccess(
  state: ProxyState,
  latency: number,
  now: number,
  random: () => number
): ProxyState {
  const testCnt = state.testCnt + 1;
  const okCnt = state.okCnt + 1;
  const nextRate = okCnt / testCnt;
  return {
    ...state,
    lastTest: now,
    lastOk: now,
    testCnt,
    okCnt,
    failStreak: 0,
    delayEwma: ewmaDelay(state.delayEwma, latency),
    lastError: undefined,
    nextTest: now + nextInterval(0, nextRate, random),
  };
}

export function applyProxyFailure(
  state: ProxyState,
  error: string,
  now: number,
  random: () => number
): ProxyState {
  const failStreak = state.failStreak + 1;
  return {
    ...state,
    lastTest: now,
    testCnt: state.testCnt + 1,
    failStreak,
    lastError: error,
    // 失败不改 delayEwma，只靠 latencyConfidence 降低旧延迟权重。
    nextTest: now + nextInterval(failStreak, successRate(state), random),
  };
}

function ewmaDelay(prev: number | null, cur: number, alpha = 0.3): number {
  return prev === null ? cur : alpha * cur + (1 - alpha) * prev;
}

/** 对齐 exportAvailable 的 isFresh：lastOk 在 TTL 内才算「近期可用」。 */
export function isProxyFresh(
  state: ProxyState,
  now: number,
  resultTtlHours: number
): boolean {
  if (state.lastOk === null) return false;
  return now - state.lastOk <= resultTtlHours * 3600;
}

export function proxyLatencyConfidence(
  state: ProxyState,
  context: ProxyScoreContext
): number {
  return latencyConfidence(state, {
    now: context.now,
    resultTtlHours: context.resultTtlHours,
  });
}

export function proxyScore(
  state: ProxyState,
  context: ProxyScoreContext
): number {
  return scoreNode(toScoreLike(state), 'latency', {
    now: context.now,
    resultTtlHours: context.resultTtlHours,
  });
}

/**
 * 排序：score 降序 → delayEwma 升序 → url 字典序（对齐 exportAvailable）。
 * 只输出 TTL 内且 failStreak < 3 的代理。
 */
export function rankProxyStates(
  states: readonly ProxyState[],
  context: ProxyScoreContext
): RankedProxy[] {
  const ranked: Array<{ state: ProxyState; score: number }> = [];
  for (const state of states) {
    if (!isProxyFresh(state, context.now, context.resultTtlHours)) continue;
    if (state.failStreak >= 3) continue;
    if (state.delayEwma === null) continue;
    ranked.push({ state, score: proxyScore(state, context) });
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      (a.state.delayEwma ?? Number.MAX_SAFE_INTEGER) -
        (b.state.delayEwma ?? Number.MAX_SAFE_INTEGER) ||
      a.state.url.localeCompare(b.state.url)
  );

  return ranked.map(({ state, score }) => ({
    url: state.url,
    // 排序用 EWMA；对外的 latency 保持「本机实测毫秒」语义。
    latency: Math.round(state.delayEwma as number),
    source: state.sources[0] ?? '',
    sources: [...state.sources],
    score,
  }));
}

/** 超过 goneAfterDays 未出现在候选里的代理直接删除（对齐 incremental 的 GONE）。 */
export function selectGoneProxies(
  states: Iterable<ProxyState>,
  now: number,
  goneAfterDays: number
): string[] {
  const gone: string[] = [];
  for (const state of states) {
    if (now - state.lastSeen > goneAfterDays * 86400) gone.push(state.url);
  }
  return gone;
}

/** 金丝雀：长期稳定的代理，失败率超阈值说明本轮环境异常。 */
export function pickProxyCanaries(
  states: Iterable<ProxyState>,
  count: number,
  context: ProxyScoreContext,
  minTests = 2
): ProxyState[] {
  if (count <= 0) return [];
  const candidates = [...states].filter(
    (state) =>
      state.lastOk !== null &&
      state.failStreak === 0 &&
      state.testCnt >= minTests &&
      successRate(state) >= 0.8
  );
  candidates.sort(
    (a, b) => proxyScore(b, context) - proxyScore(a, context)
  );
  return candidates.slice(0, count);
}

export { SCORE_VERSION };
