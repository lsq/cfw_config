import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseNodeTestCacheEntry, type NodeTestCacheEntry } from './node-cache';
import type { Engine } from './types';

const CACHE_VERSION = 4;
let tmpSequence = 0;

export interface TestCacheEntry {
  /** 缓存写入时间（测速完成时间） */
  at: number;
  /** 配置/CLI 请求的引擎，用于判断测速配置是否变化 */
  requestedEngine: Engine;
  /** 实际执行测速的引擎（可能因 mihomo 失败降级为 tcp） */
  engine: Engine;
  testUrl: string;
  timeoutMs: number;
  /** 当前文件涉及 provider 的 mode 指纹 */
  providerModesHash: string;
  /** 测速引擎路径、URL、超时、并发等配置指纹 */
  testHash: string;
  /** 启用 cacheFingerprint 时保存 _nodp.yaml 内容 hash */
  fingerprint?: string;
  total: number;
  ok: number;
  bypassed: number;
}

interface TestCacheFile {
  version: number;
  files: Record<string, TestCacheEntry>;
  nodes: Record<string, NodeTestCacheEntry>;
  nodeTestHash?: string;
}

export interface TestCacheData {
  files: Map<string, TestCacheEntry>;
  nodes: Map<string, NodeTestCacheEntry>;
  nodeTestHash?: string;
}

export function testCacheFile(dir: string): string {
  return path.join(dir, '.test-cache.json');
}

export function fingerprintText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEngine(value: unknown): value is Engine {
  return value === 'mihomo' || value === 'tcp';
}

function parseEntry(value: unknown): TestCacheEntry | null {
  if (!isRecord(value)) return null;
  const {
    at,
    requestedEngine,
    engine,
    testUrl,
    timeoutMs,
    providerModesHash,
    testHash,
    fingerprint,
    total,
    ok,
    bypassed,
  } = value;

  if (
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    !isEngine(requestedEngine) ||
    !isEngine(engine) ||
    typeof testUrl !== 'string' ||
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    typeof providerModesHash !== 'string' ||
    typeof testHash !== 'string' ||
    typeof total !== 'number' ||
    !Number.isFinite(total) ||
    typeof ok !== 'number' ||
    !Number.isFinite(ok) ||
    typeof bypassed !== 'number' ||
    !Number.isFinite(bypassed) ||
    (fingerprint !== undefined && typeof fingerprint !== 'string')
  ) {
    return null;
  }

  return {
    at,
    requestedEngine,
    engine,
    testUrl,
    timeoutMs,
    providerModesHash,
    testHash,
    total,
    ok,
    bypassed,
    ...(typeof fingerprint === 'string' ? { fingerprint } : {}),
  };
}

export async function loadTestCache(dir: string): Promise<TestCacheData> {
  const file = testCacheFile(dir);
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { files: new Map(), nodes: new Map() };
    }
    throw error;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`测速缓存不是合法 JSON: ${file}`);
  }

  if (
    !isRecord(data) ||
    data.version !== CACHE_VERSION ||
    !isRecord(data.files) ||
    (data.nodes !== undefined && !isRecord(data.nodes)) ||
    (data.nodeTestHash !== undefined && typeof data.nodeTestHash !== 'string')
  ) {
    throw new Error(`测速缓存格式不受支持: ${file}`);
  }

  const entries = new Map<string, TestCacheEntry>();
  for (const [key, value] of Object.entries(data.files)) {
    const entry = parseEntry(value);
    if (entry) entries.set(key, entry);
  }
  const nodes = new Map<string, NodeTestCacheEntry>();
  for (const [key, value] of Object.entries(data.nodes ?? {})) {
    const entry = parseNodeTestCacheEntry(value);
    if (entry) nodes.set(key, entry);
  }
  return {
    files: entries,
    nodes,
    ...(typeof data.nodeTestHash === 'string'
      ? { nodeTestHash: data.nodeTestHash }
      : {}),
  };
}

export async function saveTestCache(
  dir: string,
  cache: TestCacheData
): Promise<void> {
  const file = testCacheFile(dir);
  const data: TestCacheFile = {
    version: CACHE_VERSION,
    files: Object.fromEntries(cache.files),
    nodes: Object.fromEntries(cache.nodes),
    ...(cache.nodeTestHash !== undefined
      ? { nodeTestHash: cache.nodeTestHash }
      : {}),
  };
  const text = `${JSON.stringify(data, null, 2)}\n`;
  await mkdir(dir, { recursive: true });

  const tmp = `${file}.${process.pid}.${++tmpSequence}.tmp`;
  await writeFile(tmp, text, 'utf8');
  try {
    await rename(tmp, file);
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    await writeFile(file, text, 'utf8');
  }
}

export interface TestCacheCheck {
  now: number;
  interval: number;
  requestedEngine: Engine;
  testUrl: string;
  timeoutMs: number;
  providerModesHash: string;
  testHash: string;
  /** 启用 fingerprint 时传入当前文件 hash，否则传 undefined */
  fingerprint?: string;
}

/** 返回缓存年龄；不满足条件返回 null。 */
export function testCacheAge(
  entry: TestCacheEntry,
  opts: TestCacheCheck
): number | null {
  if (opts.interval <= 0) return null;
  if (entry.requestedEngine !== opts.requestedEngine) return null;
  if (entry.testUrl !== opts.testUrl) return null;
  if (entry.timeoutMs !== opts.timeoutMs) return null;
  if (entry.providerModesHash !== opts.providerModesHash) return null;
  if (entry.testHash !== opts.testHash) return null;
  if (
    opts.fingerprint !== undefined &&
    entry.fingerprint !== opts.fingerprint
  ) {
    return null;
  }

  const ageMs = opts.now - entry.at;
  if (ageMs < 0 || ageMs >= opts.interval) return null;
  return ageMs;
}
