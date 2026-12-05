import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { atomicWriteJson } from './io';

export interface StoreMeta {
  lastFullAt: number;
}

export function metaFile(dir: string): string {
  return path.join(dir, 'meta.json');
}

export async function loadMeta(dir: string): Promise<StoreMeta> {
  try {
    const raw = JSON.parse(await readFile(metaFile(dir), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { lastFullAt: 0 };
    }
    const value = raw as Record<string, unknown>;
    return {
      lastFullAt:
        typeof value.lastFullAt === 'number' ? value.lastFullAt : 0,
    };
  } catch {
    return { lastFullAt: 0 };
  }
}

export async function saveMeta(dir: string, meta: StoreMeta): Promise<void> {
  await atomicWriteJson(metaFile(dir), meta);
}
