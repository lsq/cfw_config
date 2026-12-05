import path from 'node:path';
import { writeProxyFile } from '../../output';
import type { ClashProxy } from '../../types';
import type { NodeState, NodeStore } from '../types';
import { atomicWriteJson } from '../store/io';
import {
  DEFAULT_SCORE_PROFILE,
  latencyConfidence,
  scoreNode,
  SCORE_VERSION,
  type ScoreProfile,
} from '../scoring/score';

export interface ExportOptions {
  dir: string;
  now: number;
  resultTtlHours: number;
  minScore?: number;
  /** 评分档；默认 latency。 */
  scoreProfile?: ScoreProfile;
  /** 不参与测速、直接保留的节点（provider mode=skipTest）。 */
  bypass?: readonly { fp: string; proxy: ClashProxy }[];
}

export interface ExportedNode {
  fp: string;
  score: number;
  latencyConfidence: number;
  speedSource: 'missing' | 'measured';
  state: NodeState;
  proxy: ClashProxy;
}

export interface ExportResult {
  count: number;
  yamlFile: string;
  jsonFile: string;
  summaryFile: string;
  scoreProfile: ScoreProfile;
  scoreVersion: number;
  measured: number;
  missing: number;
  averageLatencyConfidence: number;
  nodes: ExportedNode[];
}

function isFresh(state: NodeState, now: number, ttlHours: number): boolean {
  if (state.lastOk === null) return false;
  return now - state.lastOk <= ttlHours * 3600;
}

export async function exportAvailable(
  store: NodeStore,
  options: ExportOptions
): Promise<ExportResult> {
  const exported: ExportedNode[] = [];
  const scoreProfile = options.scoreProfile ?? DEFAULT_SCORE_PROFILE;
  const scoreContext = {
    now: options.now,
    resultTtlHours: options.resultTtlHours,
  };
  for (const state of store.all()) {
    if (!isFresh(state, options.now, options.resultTtlHours)) continue;
    if (state.failStreak >= 3) continue;
    const proxy = store.getRaw(state.fp);
    if (!proxy) continue;
    const score = scoreNode(state, scoreProfile, scoreContext);
    const confidence = latencyConfidence(state, scoreContext);
    if (options.minScore !== undefined && score < options.minScore) continue;
    exported.push({
      fp: state.fp,
      score,
      latencyConfidence: confidence,
      speedSource: state.speedEwma === null ? 'missing' : 'measured',
      state,
      proxy,
    });
  }

  if (options.bypass && options.bypass.length > 0) {
    const seen = new Set(exported.map((item) => item.fp));
    for (const item of options.bypass) {
      if (seen.has(item.fp)) continue;
      seen.add(item.fp);
      const state: NodeState = {
        fp: item.fp,
        server: String(item.proxy.server ?? ''),
        type: String(item.proxy.type ?? ''),
        firstSeen: options.now,
        lastSeen: options.now,
        lastTest: options.now,
        lastOk: options.now,
        testCnt: 0,
        okCnt: 0,
        failStreak: 0,
        delayEwma: null,
        speedEwma: null,
        nextTest: options.now,
        lastStage: 'l2',
        lastError: 'provider skipTest',
      };
      exported.push({
        fp: item.fp,
        score: 0,
        latencyConfidence: 0,
        speedSource: 'missing',
        state,
        proxy: item.proxy,
      });
    }
  }

  exported.sort(
    (a, b) =>
      b.score - a.score ||
      (a.state.delayEwma ?? Number.MAX_SAFE_INTEGER) -
        (b.state.delayEwma ?? Number.MAX_SAFE_INTEGER)
  );

  const yamlFile = path.join(options.dir, 'available.yaml');
  const jsonFile = path.join(options.dir, 'available.json');
  const summaryFile = path.join(options.dir, 'summary.json');
  const averageLatencyConfidence =
    exported.length > 0
      ? exported.reduce((sum, item) => sum + item.latencyConfidence, 0) /
        exported.length
      : 0;
  await writeProxyFile(
    yamlFile,
    exported.map((item) => item.proxy)
  );
  await atomicWriteJson(jsonFile, {
    generatedAt: options.now,
    count: exported.length,
    scoreProfile,
    scoreVersion: SCORE_VERSION,
    speedSource: {
      measured: exported.filter((item) => item.speedSource === 'measured')
        .length,
      missing: exported.filter((item) => item.speedSource === 'missing').length,
    },
    latencyConfidence: {
      average: averageLatencyConfidence,
      zero: exported.filter((item) => item.latencyConfidence === 0).length,
    },
    nodes: exported.map((item) => ({
      fp: item.fp,
      score: item.score,
      scoreProfile,
      speedSource: item.speedSource,
      latencyConfidence: item.latencyConfidence,
      state: item.state,
      proxy: item.proxy,
    })),
  });
  await atomicWriteJson(summaryFile, {
    generatedAt: options.now,
    count: exported.length,
    resultTtlHours: options.resultTtlHours,
    minScore: options.minScore ?? null,
    scoreProfile,
    scoreVersion: SCORE_VERSION,
    speedSource: {
      measured: exported.filter((item) => item.speedSource === 'measured')
        .length,
      missing: exported.filter((item) => item.speedSource === 'missing').length,
    },
    latencyConfidence: {
      average: averageLatencyConfidence,
      zero: exported.filter((item) => item.latencyConfidence === 0).length,
    },
  });
  return {
    count: exported.length,
    yamlFile,
    jsonFile,
    summaryFile,
    scoreProfile,
    scoreVersion: SCORE_VERSION,
    measured: exported.filter((item) => item.speedSource === 'measured').length,
    missing: exported.filter((item) => item.speedSource === 'missing').length,
    averageLatencyConfidence,
    nodes: exported,
  };
}
