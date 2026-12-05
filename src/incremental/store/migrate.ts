import type { ClashProxy } from '../../types';
import type { NodeState } from '../types';

export const NODES_VERSION = 1;
export const STATE_VERSION = 1;

export interface PersistedNodes {
  version: number;
  nodes: Record<string, ClashProxy>;
}

export interface PersistedState {
  version: number;
  savedAt: number;
  states: Record<string, NodeState>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function optionalNumber(value: unknown): number | null {
  return isNumber(value) ? value : null;
}

export function migrateNodesFile(value: unknown): PersistedNodes {
  if (!isRecord(value) || !isNumber(value.version) || !isRecord(value.nodes)) {
    throw new Error('nodes.json 格式不受支持');
  }
  if (value.version > NODES_VERSION) {
    throw new Error(
      `nodes.json 版本 ${value.version} 高于当前支持版本 ${NODES_VERSION}`
    );
  }
  const nodes: Record<string, ClashProxy> = {};
  for (const [fp, raw] of Object.entries(value.nodes)) {
    if (isRecord(raw) && typeof raw.type === 'string') {
      nodes[fp] = raw as unknown as ClashProxy;
    }
  }
  return { version: NODES_VERSION, nodes };
}

function normalizeState(fp: string, value: unknown): NodeState | null {
  if (!isRecord(value)) return null;
  const firstSeen = isNumber(value.firstSeen) ? value.firstSeen : 0;
  const lastSeen = isNumber(value.lastSeen) ? value.lastSeen : firstSeen;
  return {
    fp,
    server: typeof value.server === 'string' ? value.server : '',
    type: typeof value.type === 'string' ? value.type : '',
    firstSeen,
    lastSeen,
    lastTest: optionalNumber(value.lastTest),
    lastOk: optionalNumber(value.lastOk),
    testCnt: isNumber(value.testCnt) ? value.testCnt : 0,
    okCnt: isNumber(value.okCnt) ? value.okCnt : 0,
    failStreak: isNumber(value.failStreak) ? value.failStreak : 0,
    delayEwma: optionalNumber(value.delayEwma),
    speedEwma: optionalNumber(value.speedEwma),
    nextTest: isNumber(value.nextTest) ? value.nextTest : 0,
    ...(value.lastStage === 'l0' ||
    value.lastStage === 'l1' ||
    value.lastStage === 'l2'
      ? { lastStage: value.lastStage }
      : {}),
    ...(typeof value.lastError === 'string'
      ? { lastError: value.lastError }
      : {}),
  };
}

export function migrateStateFile(value: unknown): PersistedState {
  if (!isRecord(value) || !isNumber(value.version) || !isRecord(value.states)) {
    throw new Error('state.json 格式不受支持');
  }
  if (value.version > STATE_VERSION) {
    throw new Error(
      `state.json 版本 ${value.version} 高于当前支持版本 ${STATE_VERSION}`
    );
  }
  const states: Record<string, NodeState> = {};
  for (const [fp, state] of Object.entries(value.states)) {
    const normalized = normalizeState(fp, state);
    if (normalized) states[fp] = normalized;
  }
  return {
    version: STATE_VERSION,
    savedAt: isNumber(value.savedAt) ? value.savedAt : 0,
    states,
  };
}
