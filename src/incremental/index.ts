export { countLegacyPrecheck, runIncremental } from './runner';
export type { IncrementalRunOptions, IncrementalDeps } from './runner';
export { runIncrementalTest } from './test';
export type { IncrementalTestOptions } from './test';
export { fingerprint, stableStringify } from './fingerprint';
export { dedupeByFingerprint, readNodpDir } from './reader';
export {
  classify,
  nextInterval,
  nextTestAt,
  selectDue,
  successRate,
} from './scheduler';
export {
  DEFAULT_SCORE_PROFILE,
  ewma,
  latencyConfidence,
  scoreNode,
  SCORE_VERSION,
} from './scoring/score';
export type { ScoreProfile } from './scoring/score';
export { canaryVerdict, pickCanaries } from './guard';
export { exportAvailable } from './output';
export { writeTestedSnapshot } from './output/tested';
export { JsonNodeStore, MemoryNodeStore, StoreLockTimeoutError } from './store';
export type { NodeState, NodeStore, IncrementalSummary } from './types';
export type { L0Result, L1Result, L2Outcome, SelectDueResult } from './types';
export { isBlockedAddress, l0Filter, l1Filter, l2Test } from './stages';
