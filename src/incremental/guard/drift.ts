import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson } from '../store/io';

export interface DriftState {
  at: number;
  escalated: boolean;
  ratio: number;
  failureRate: number;
  sampled: number;
}

export function driftFile(dir: string): string {
  return path.join(dir, 'drift.json');
}

export async function loadDriftState(dir: string): Promise<DriftState | null> {
  try {
    const raw = JSON.parse(await readFile(driftFile(dir), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const value = raw as Record<string, unknown>;
    if (
      typeof value.at !== 'number' ||
      typeof value.escalated !== 'boolean' ||
      typeof value.ratio !== 'number' ||
      typeof value.failureRate !== 'number' ||
      typeof value.sampled !== 'number'
    ) {
      return null;
    }
    return {
      at: value.at,
      escalated: value.escalated,
      ratio: value.ratio,
      failureRate: value.failureRate,
      sampled: value.sampled,
    };
  } catch {
    return null;
  }
}

export async function saveDriftState(
  dir: string,
  state: DriftState
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await atomicWriteJson(driftFile(dir), state);
}

export function driftFailureRate(
  results: readonly { ok: boolean; skipped?: boolean }[]
): { total: number; failed: number; failureRate: number } {
  const considered = results.filter((result) => !result.skipped);
  const failed = considered.filter((result) => !result.ok).length;
  return {
    total: considered.length,
    failed,
    failureRate:
      considered.length > 0 ? failed / considered.length : 0,
  };
}

/** 漂移抽样失败率超阈值时，下一轮把抽样比例放大 3 倍。 */
export function nextDriftState(
  previousRatio: number,
  results: readonly { ok: boolean; skipped?: boolean }[],
  threshold: number,
  now: number
): DriftState {
  const { total, failureRate } = driftFailureRate(results);
  const escalated = total > 0 && failureRate > threshold;
  return {
    at: now,
    escalated,
    ratio: escalated
      ? Math.min(1, Math.max(previousRatio, 0.08) * 3)
      : previousRatio,
    failureRate,
    sampled: total,
  };
}
