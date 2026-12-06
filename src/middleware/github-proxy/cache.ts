import { randomBytes } from 'node:crypto';
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import type { GithubProxySource } from '../../config/schema';
import { SCORE_VERSION, type ProxyState } from './state';
import type { MergedCandidate, ProxyCandidate, RankedProxy } from './types';

const CACHE_VERSION = 2;
const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const DEFAULT_STALE_LOCK_MS = 10_000;
const DEFAULT_LOCK_RETRY_MS = 50;
let tmpSequence = 0;

interface CacheEntry {
  at: number;
  items: ProxyCandidate[];
}

interface LatencyEntry {
  at: number;
  proxies: RankedProxy[];
}

interface CacheFile {
  version: number;
  entries: Record<string, CacheEntry>;
  latency?: Record<string, LatencyEntry>;
  /** v2 新增：代理 URL 级持久状态 */
  proxies?: Record<string, ProxyState>;
  meta?: CacheMeta;
}

export interface CacheMeta {
  lastFullAt: number;
  scoreVersion: number;
}

interface LockInfo {
  token: string;
  pid: number;
  at: number;
}

export interface CacheOptions {
  /** 获取锁的最长等待时间，超时抛错；默认 5000ms */
  lockTimeoutMs?: number;
  /** 锁文件 mtime 超过该值视为崩溃残留，可删除；默认 10000ms */
  staleLockMs?: number;
  /** 重试间隔；默认 50ms */
  lockRetryMs?: number;
}

export interface CacheHit {
  items: ProxyCandidate[];
  ageMs: number;
}

export interface LatencyHit {
  proxies: RankedProxy[];
  ageMs: number;
}

export function cacheKeyOf(source: GithubProxySource): string {
  return JSON.stringify(source);
}

/** 测速结果只与候选 URL、来源、测速目标和预期内容有关。 */
export function latencyKeyOf(
  candidates: readonly MergedCandidate[],
  opts: { target: string; expect?: string; timeout: number }
): string {
  const items = candidates
    .map((c) => ({ url: c.url, sources: c.sources }))
    .sort((a, b) => a.url.localeCompare(b.url));
  return JSON.stringify({
    target: opts.target,
    expect: opts.expect ?? '',
    timeout: opts.timeout,
    items,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toCandidate(value: unknown): ProxyCandidate | null {
  if (!isRecord(value)) return null;
  const { url, source, apiStatus, apiLatency } = value;
  if (
    typeof url !== 'string' ||
    !url.trim() ||
    typeof source !== 'string' ||
    !source.trim()
  ) {
    return null;
  }

  const candidate: ProxyCandidate = { url, source };
  if (apiStatus === 'ok' || apiStatus === 'failed')
    candidate.apiStatus = apiStatus;
  if (typeof apiLatency === 'number' && Number.isFinite(apiLatency))
    candidate.apiLatency = apiLatency;
  return candidate;
}

function toRankedProxy(value: unknown): RankedProxy | null {
  if (!isRecord(value)) return null;
  const { url, latency, source, sources } = value;
  if (
    typeof url !== 'string' ||
    !url.trim() ||
    typeof latency !== 'number' ||
    !Number.isFinite(latency)
  ) {
    return null;
  }

  const firstSource = typeof source === 'string' ? source : '';
  const allSources = Array.isArray(sources)
    ? sources.filter((s): s is string => typeof s === 'string')
    : firstSource
      ? [firstSource]
      : [];
  return { url, latency, source: firstSource, sources: allSources };
}

function parseEntry(value: unknown): CacheEntry | null {
  if (
    !isRecord(value) ||
    typeof value.at !== 'number' ||
    !Number.isFinite(value.at) ||
    !Array.isArray(value.items)
  ) {
    return null;
  }

  const items = value.items
    .map(toCandidate)
    .filter((item): item is ProxyCandidate => item !== null);
  return { at: value.at, items };
}

function parseLatencyEntry(value: unknown): LatencyEntry | null {
  if (
    !isRecord(value) ||
    typeof value.at !== 'number' ||
    !Number.isFinite(value.at) ||
    !Array.isArray(value.proxies)
  ) {
    return null;
  }

  const proxies = value.proxies
    .map(toRankedProxy)
    .filter((item): item is RankedProxy => item !== null);
  return { at: value.at, proxies };
}

function toProxyState(value: unknown): ProxyState | null {
  if (!isRecord(value)) return null;
  const { url, sources, firstSeen, lastSeen, testCnt, okCnt, failStreak, nextTest } = value;
  if (typeof url !== 'string' || !url.trim()) return null;
  if (!Array.isArray(sources)) return null;

  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const optNum = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  const state: ProxyState = {
    url,
    sources: sources.filter((s): s is string => typeof s === 'string'),
    firstSeen: num(firstSeen, 0),
    lastSeen: num(lastSeen, 0),
    lastTest: optNum(value.lastTest),
    lastOk: optNum(value.lastOk),
    testCnt: num(testCnt, 0),
    okCnt: num(okCnt, 0),
    failStreak: num(failStreak, 0),
    delayEwma: optNum(value.delayEwma),
    nextTest: num(nextTest, 0),
  };
  if (typeof value.lastError === 'string') state.lastError = value.lastError;
  return state;
}

/**
 * v1 缓存没有 proxies 表；从最后一次 latency 条目反推初始化。
 * 注意：v1 的 `at` 是**毫秒**（与 entries/latency 一致），ProxyState 用**秒**。
 */
function migrateV1Proxies(
  latency: Map<string, LatencyEntry>
): Map<string, ProxyState> {
  const states = new Map<string, ProxyState>();
  for (const entry of latency.values()) {
    const atSec = Math.floor(entry.at / 1000);
    for (const proxy of entry.proxies) {
      const existing = states.get(proxy.url);
      // 多个 latency 条目并存时保留 at 较新的那个
      if (existing && existing.lastOk !== null && existing.lastOk >= atSec)
        continue;
      states.set(proxy.url, {
        url: proxy.url,
        sources: [...proxy.sources],
        firstSeen: atSec,
        lastSeen: atSec,
        lastTest: atSec,
        lastOk: atSec,
        testCnt: 1,
        okCnt: 1,
        failStreak: 0,
        delayEwma: proxy.latency,
        // 立即到期：迁移后的第一轮会重新实测
        nextTest: 0,
      });
    }
  }
  return states;
}

interface CacheData {
  entries: Map<string, CacheEntry>;
  latency: Map<string, LatencyEntry>;
  proxies: Map<string, ProxyState>;
  meta: CacheMeta;
}

function defaultMeta(): CacheMeta {
  return { lastFullAt: 0, scoreVersion: SCORE_VERSION };
}

async function readCacheFile(file: string): Promise<CacheData> {
  const data: CacheData = {
    entries: new Map(),
    latency: new Map(),
    proxies: new Map(),
    meta: defaultMeta(),
  };

  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return data;
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`缓存文件不是合法 JSON: ${file}`);
  }

  if (!isRecord(parsed) || !isRecord(parsed.entries)) {
    throw new Error(`缓存文件格式不受支持: ${file}`);
  }
  const version = parsed.version;
  if (version !== 1 && version !== CACHE_VERSION) {
    throw new Error(`缓存文件格式不受支持: ${file}`);
  }

  for (const [key, value] of Object.entries(parsed.entries)) {
    const entry = parseEntry(value);
    if (entry) data.entries.set(key, entry);
  }
  if (parsed.latency !== undefined) {
    if (!isRecord(parsed.latency)) {
      throw new Error(`缓存文件格式不受支持: ${file}`);
    }
    for (const [key, value] of Object.entries(parsed.latency)) {
      const entry = parseLatencyEntry(value);
      if (entry) data.latency.set(key, entry);
    }
  }

  if (version === 1) {
    // v1 -> v2：entries / latency 原样保留，proxies 从 latency 反推
    data.proxies = migrateV1Proxies(data.latency);
    return data;
  }

  if (parsed.proxies !== undefined) {
    if (!isRecord(parsed.proxies)) {
      throw new Error(`缓存文件格式不受支持: ${file}`);
    }
    for (const [key, value] of Object.entries(parsed.proxies)) {
      const state = toProxyState(value);
      if (state) data.proxies.set(state.url, state);
    }
  }
  if (isRecord(parsed.meta)) {
    const lastFullAt = parsed.meta.lastFullAt;
    const scoreVersion = parsed.meta.scoreVersion;
    data.meta = {
      lastFullAt:
        typeof lastFullAt === 'number' && Number.isFinite(lastFullAt)
          ? lastFullAt
          : 0,
      scoreVersion:
        typeof scoreVersion === 'number' && Number.isFinite(scoreVersion)
          ? scoreVersion
          : SCORE_VERSION,
    };
  }
  return data;
}

async function writeCacheFile(
  file: string,
  entries: Map<string, CacheEntry>,
  latency: Map<string, LatencyEntry>,
  proxies: Map<string, ProxyState>,
  meta: CacheMeta
): Promise<void> {
  const payload: CacheFile = {
    version: CACHE_VERSION,
    entries: Object.fromEntries(entries),
    latency: Object.fromEntries(latency),
    proxies: Object.fromEntries(proxies),
    meta,
  };
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  await mkdir(path.dirname(file), { recursive: true });

  const tmp = `${file}.${process.pid}.${++tmpSequence}.tmp`;
  await writeFile(tmp, text, 'utf8');
  try {
    await rename(tmp, file);
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    await writeFile(file, text, 'utf8');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireCacheLock(
  file: string,
  options: CacheOptions = {}
): Promise<() => Promise<void>> {
  const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
  const lockRetryMs = options.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS;
  const lockFile = `${file}.lock`;
  const token = `${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`;
  const deadline = Date.now() + lockTimeoutMs;

  await mkdir(path.dirname(lockFile), { recursive: true });

  for (;;) {
    try {
      const handle = await open(lockFile, 'wx');
      try {
        const info: LockInfo = { token, pid: process.pid, at: Date.now() };
        await handle.writeFile(JSON.stringify(info), 'utf8');
      } finally {
        await handle.close();
      }

      return async () => {
        try {
          const raw = await readFile(lockFile, 'utf8');
          const info = JSON.parse(raw) as Partial<LockInfo>;
          if (info.token !== token) return;
          await rm(lockFile, { force: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;

      try {
        const info = await stat(lockFile);
        if (Date.now() - info.mtimeMs >= staleLockMs) {
          await rm(lockFile, { force: true });
          continue;
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw statError;
      }

      if (Date.now() >= deadline) {
        throw new Error(`获取缓存锁超时: ${lockFile}`);
      }
      await sleep(lockRetryMs);
    }
  }
}

export class GithubProxyCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly latency = new Map<string, LatencyEntry>();
  private readonly proxies = new Map<string, ProxyState>();
  /** 本进程显式删除的 URL；flush 时不采纳磁盘上的同名旧条目 */
  private readonly deleted = new Set<string>();
  private meta: CacheMeta = defaultMeta();
  private loaded = false;
  private dirty = false;
  private mutation = 0;

  constructor(
    private readonly file: string,
    private readonly options: CacheOptions = {}
  ) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;

    const data = await readCacheFile(this.file);
    for (const [key, entry] of data.entries) this.entries.set(key, entry);
    for (const [key, entry] of data.latency) this.latency.set(key, entry);
    for (const [key, state] of data.proxies) this.proxies.set(key, state);
    this.meta = data.meta;
  }

  get(key: string, now: number, interval: number): CacheHit | null {
    if (interval <= 0) return null;
    const entry = this.entries.get(key);
    if (!entry) return null;

    const ageMs = now - entry.at;
    if (ageMs < 0 || ageMs >= interval) return null;
    return { items: entry.items, ageMs };
  }

  getLatency(key: string, now: number, interval: number): LatencyHit | null {
    if (interval <= 0) return null;
    const entry = this.latency.get(key);
    if (!entry) return null;

    const ageMs = now - entry.at;
    if (ageMs < 0 || ageMs >= interval) return null;
    return { proxies: entry.proxies, ageMs };
  }

  set(key: string, items: ProxyCandidate[], now: number): void {
    this.entries.set(key, { at: now, items });
    this.markDirty();
  }

  setLatency(key: string, proxies: RankedProxy[], now: number): void {
    this.latency.set(key, { at: now, proxies });
    this.markDirty();
  }

  /** 代理级持久状态；不存在时返回 undefined。 */
  getProxyState(url: string): ProxyState | undefined {
    return this.proxies.get(url);
  }

  allProxyStates(): ProxyState[] {
    return [...this.proxies.values()];
  }

  setProxyState(state: ProxyState): void {
    this.proxies.set(state.url, state);
    this.markDirty();
  }

  deleteProxyStates(urls: readonly string[]): number {
    let deleted = 0;
    for (const url of urls) {
      if (this.proxies.delete(url)) {
        deleted += 1;
        // GONE 删除必须胜出，不能被磁盘上的旧条目复活
        this.deleted.add(url);
      }
    }
    if (deleted > 0) this.markDirty();
    return deleted;
  }

  getMeta(): CacheMeta {
    return { ...this.meta };
  }

  setMeta(meta: CacheMeta): void {
    this.meta = { ...meta };
    this.markDirty();
  }

  private markDirty(): void {
    this.dirty = true;
    this.mutation += 1;
  }

  async flush(): Promise<void> {
    if (!this.dirty) return;

    const mutation = this.mutation;
    const release = await acquireCacheLock(this.file, this.options);
    try {
      const onDisk = await readCacheFile(this.file);
      for (const [key, entry] of onDisk.entries) {
        const current = this.entries.get(key);
        if (!current || entry.at > current.at) this.entries.set(key, entry);
      }
      for (const [key, entry] of onDisk.latency) {
        const current = this.latency.get(key);
        if (!current || entry.at > current.at) this.latency.set(key, entry);
      }
      // 代理状态按 lastSeen 合并：磁盘上更新的那个胜出；显式删除的条目不复活。
      for (const [key, state] of onDisk.proxies) {
        if (this.deleted.has(key)) continue;
        const current = this.proxies.get(key);
        if (!current || state.lastSeen > current.lastSeen)
          this.proxies.set(key, state);
      }
      // meta：lastFullAt 取较大值
      const meta: CacheMeta = {
        lastFullAt: Math.max(this.meta.lastFullAt, onDisk.meta.lastFullAt),
        scoreVersion: Math.max(
          this.meta.scoreVersion,
          onDisk.meta.scoreVersion
        ),
      };
      await writeCacheFile(
        this.file,
        this.entries,
        this.latency,
        this.proxies,
        meta
      );
    } finally {
      await release();
    }

    if (this.mutation === mutation) this.dirty = false;
  }
}
