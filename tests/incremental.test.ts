import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { load } from 'js-yaml';
import { writeProxyFile } from '../src/output';
import type { ClashProxy } from '../src/types';
import {
  canaryVerdict,
  classify,
  ewma,
  exportAvailable,
  fingerprint,
  isBlockedAddress,
  latencyConfidence,
  l0Filter,
  l1Filter,
  l2Test,
  nextInterval,
  nextTestAt,
  pickCanaries,
  scoreNode,
  selectDue,
  successRate,
  runIncremental,
  countLegacyPrecheck,
} from '../src/incremental';
import { dedupeByFingerprint, readNodpDir } from '../src/incremental/reader';
import {
  JsonNodeStore,
  MemoryNodeStore,
  StoreLockTimeoutError,
  acquireStoreLock,
  loadMeta,
} from '../src/incremental/store';
import {
  loadDriftState,
  nextDriftState,
  saveDriftState,
} from '../src/incremental/guard';
import { delayScore, speedScore } from '../src/incremental/scoring/score';
import type { NodeState } from '../src/incremental/types';

const dirs: string[] = [];

async function tempDir(prefix = 'incremental-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function proxy(
  name: string,
  port = 443,
  overrides: Partial<ClashProxy> = {}
): ClashProxy {
  return {
    name,
    type: 'ss',
    server: 'node.example.com',
    port,
    cipher: 'aes-128-gcm',
    password: 'p',
    ...overrides,
  };
}

function state(fp: string, overrides: Partial<NodeState> = {}): NodeState {
  return {
    fp,
    server: 'node.example.com',
    type: 'ss',
    firstSeen: 0,
    lastSeen: 100,
    lastTest: 100,
    lastOk: 100,
    testCnt: 5,
    okCnt: 5,
    failStreak: 0,
    delayEwma: 100,
    speedEwma: null,
    nextTest: 0,
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('fingerprint', () => {
  it('忽略 name，key 顺序不影响结果', () => {
    const a = proxy('a', 443, { uuid: 'u1', network: 'ws' });
    const b: ClashProxy = {
      network: 'ws',
      uuid: 'u1',
      password: 'p',
      cipher: 'aes-128-gcm',
      port: 443,
      server: 'node.example.com',
      type: 'ss',
      name: 'b',
    };
    expect(fingerprint(a)).toBe(fingerprint(b));
  });

  it('认证字段、network、ws-opts 变化会让指纹变化', () => {
    const base = proxy('a');
    expect(fingerprint({ ...base, password: 'other' })).not.toBe(
      fingerprint(base)
    );
    expect(fingerprint({ ...base, network: 'ws' })).not.toBe(fingerprint(base));
    expect(fingerprint({ ...base, 'ws-opts': { path: '/x' } })).not.toBe(
      fingerprint(base)
    );
  });
});

describe('reader', () => {
  it('读取 nodp 目录并按指纹去重，保留首次出现', async () => {
    const dir = await tempDir('incremental-reader-');
    const a = proxy('first', 1);
    const renamed = { ...a, name: 'second' };
    await writeProxyFile(path.join(dir, 'a_nodp.yaml'), [a, renamed]);
    await writeProxyFile(path.join(dir, 'b_nodp.yaml'), [proxy('other', 2)]);
    const read = await readNodpDir(dir);
    expect(read.files).toBe(2);
    expect(read.proxies).toHaveLength(3);
    const deduped = dedupeByFingerprint(read.proxies);
    expect(deduped.items).toHaveLength(2);
    expect(deduped.duplicates).toBe(1);
    expect(deduped.items[0]?.proxy.name).toBe('first');
  });
});

describe('scheduler', () => {
  it('按状态给出复测间隔，并保留 ±20% 抖动', () => {
    expect(successRate({ okCnt: 4, testCnt: 5 })).toBe(0.8);
    expect(nextInterval(0, 0.9, () => 0.5)).toBe(3600);
    expect(nextInterval(0, 0.5, () => 0.5)).toBe(14_400);
    expect(nextInterval(1, 0.5, () => 0.5)).toBe(21_600);
    expect(nextInterval(3, 0.5, () => 0)).toBe(Math.round(24 * 3600 * 0.8));
    expect(nextInterval(20, 0.5, () => 1)).toBe(Math.round(7 * 86400 * 1.2));
    expect(nextTestAt(1000, 0, 1, () => 0.5)).toBe(4600);
  });

  it('selectDue 选到期节点并抽样未到期节点，不重复', () => {
    const states = [
      state('due', { nextTest: 0 }),
      state('future1', { nextTest: 1000 }),
      state('future2', { nextTest: 1000 }),
      state('future3', { nextTest: 1000 }),
    ];
    const result = selectDue(states, {
      now: 100,
      sampleRatio: 0.8,
      random: () => 0.5,
    });
    expect(result.due.map((item) => item.fp)).toEqual(['due']);
    expect(result.sampled).toHaveLength(2);
    expect(new Set(result.sampled.map((item) => item.fp)).size).toBe(2);
    expect(result.sampled.some((item) => item.fp === 'due')).toBe(false);
  });

  it('full 时全量返回，不做抽样', () => {
    const result = selectDue(
      [state('a', { nextTest: 999 }), state('b', { nextTest: 999 })],
      { now: 100, sampleRatio: 0.1, full: true }
    );
    expect(result.due).toHaveLength(2);
    expect(result.sampled).toEqual([]);
  });

  it('classify 覆盖 NEW/HOT/WARM/COLD/DEAD/GONE', () => {
    expect(classify(state('n', { lastTest: null }), { now: 100 })).toBe('NEW');
    expect(classify(state('h'), { now: 100 })).toBe('HOT');
    expect(classify(state('w', { okCnt: 2, testCnt: 5 }), { now: 100 })).toBe(
      'WARM'
    );
    expect(classify(state('c', { failStreak: 1 }), { now: 100 })).toBe('COLD');
    expect(classify(state('d', { failStreak: 3 }), { now: 100 })).toBe('DEAD');
    expect(
      classify(state('g', { lastSeen: 0 }), {
        now: 8 * 86400,
        goneAfterDays: 7,
      })
    ).toBe('GONE');
  });
});

describe('NodeStore', () => {
  it('MemoryNodeStore 支持 upsert/update/delete', async () => {
    const store = new MemoryNodeStore();
    await store.load();
    const p = proxy('a');
    store.upsertMany([{ fp: 'fp-a', raw: p }], 100);
    expect(store.get('fp-a')?.nextTest).toBe(0);
    expect(store.getRaw('fp-a')).toEqual(p);
    store.update('fp-a', { failStreak: 2, nextTest: 999 });
    expect(store.get('fp-a')?.failStreak).toBe(2);
    store.deleteMany(['fp-a']);
    expect(store.get('fp-a')).toBeUndefined();
    await store.flush();
  });

  it('JsonNodeStore flush/load 往返一致', async () => {
    const dir = await tempDir();
    const store = new JsonNodeStore(dir);
    await store.load();
    const p = proxy('a');
    store.upsertMany([{ fp: 'fp-a', raw: p }], 100);
    store.update('fp-a', { testCnt: 1, okCnt: 1, lastOk: 100 });
    await store.flush();

    const loaded = new JsonNodeStore(dir);
    await loaded.load();
    expect(loaded.get('fp-a')?.okCnt).toBe(1);
    expect(loaded.getRaw('fp-a')?.name).toBe('a');
    const raw = JSON.parse(
      await readFile(path.join(dir, 'state.json'), 'utf8')
    ) as { version: number; states: Record<string, unknown> };
    expect(raw.version).toBe(1);
    expect(raw.states['fp-a']).toBeDefined();
  });

  it('主文件损坏时回退 .bak', async () => {
    const dir = await tempDir();
    const store = new JsonNodeStore(dir);
    await store.load();
    store.upsertMany([{ fp: 'fp-a', raw: proxy('a') }], 100);
    await store.flush();
    await copyFile(
      path.join(dir, 'state.json'),
      path.join(dir, 'state.json.bak')
    );
    await writeFile(path.join(dir, 'state.json'), '{broken', 'utf8');

    const loaded = new JsonNodeStore(dir);
    await loaded.load();
    expect(loaded.get('fp-a')).toBeDefined();
  });

  it('支持旧版本文件迁移', async () => {
    const dir = await tempDir();
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, 'nodes.json'),
      JSON.stringify({ version: 0, nodes: { 'fp-a': proxy('a') } }),
      'utf8'
    );
    await writeFile(
      path.join(dir, 'state.json'),
      JSON.stringify({
        version: 0,
        states: {
          'fp-a': { server: 's', type: 'ss' },
        },
      }),
      'utf8'
    );
    const store = new JsonNodeStore(dir);
    await store.load();
    expect(store.get('fp-a')?.nextTest).toBe(0);
    expect(store.getRaw('fp-a')?.name).toBe('a');
  });

  it('锁可获取、超时拒绝、释放后可重新获取，并清理残留锁', async () => {
    const dir = await tempDir();
    const first = await acquireStoreLock(dir, {
      timeoutMs: 20,
      retryMs: 5,
    });
    await expect(
      acquireStoreLock(dir, { timeoutMs: 20, retryMs: 5 })
    ).rejects.toThrow(/等待缓存锁超时/);
    await first.release();
    const second = await acquireStoreLock(dir, {
      timeoutMs: 20,
      retryMs: 5,
    });
    await second.release();

    await writeFile(path.join(dir, '.lock'), '999999 0\n', 'utf8');
    const third = await acquireStoreLock(dir, { timeoutMs: 200, retryMs: 5 });
    await third.release();
  });

  it('持有锁时心跳刷新 mtime，长任务不会被判为残留', async () => {
    const dir = await tempDir();
    const first = await acquireStoreLock(dir, {
      timeoutMs: 50,
      retryMs: 5,
      staleMs: 600,
    });
    const file = path.join(dir, '.lock');
    const before = (await stat(file)).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 800));
    const after = (await stat(file)).mtimeMs;

    expect(after).toBeGreaterThan(before);
    await expect(
      acquireStoreLock(dir, { timeoutMs: 50, retryMs: 5, staleMs: 600 })
    ).rejects.toBeInstanceOf(StoreLockTimeoutError);
    await first.release();
  });
});

describe('L0 static filter', () => {
  it('只做静态过滤，域名不做 DNS 解析', async () => {
    const items = [
      { fp: 'private', proxy: proxy('private', 443, { server: '127.0.0.1' }) },
      { fp: 'port', proxy: proxy('port', 0) },
      {
        fp: 'missing',
        proxy: {
          name: 'm',
          type: 'ss',
          server: 'x.example.com',
          port: 1,
        } as ClashProxy,
      },
      {
        fp: 'type',
        proxy: proxy('type', 443, { type: 'unknown' }),
      },
      {
        fp: 'http',
        proxy: {
          name: 'http',
          type: 'vless',
          server: 'public.example.com',
          port: 443,
          uuid: 'u',
          network: 'http',
          'http-opts': { path: '/transport' },
        },
      },
      {
        fp: 'private-domain',
        proxy: proxy('private-domain', 443, {
          server: 'private.example.com',
        }),
      },
      {
        fp: 'dns-fail',
        proxy: proxy('dns-fail', 443, { server: 'bad.example.com' }),
      },
      {
        fp: 'chained',
        proxy: proxy('chained', 443, {
          server: '10.0.0.8',
          'dialer-proxy': 'front',
        }),
      },
    ];
    const result = await l0Filter(items, { concurrency: 4 });
    expect(result.accepted.map((item) => item.fp).sort()).toEqual([
      'chained',
      'dns-fail',
      'http',
      'private-domain',
    ]);
    const http = result.accepted.find((item) => item.fp === 'http');
    expect(http?.proxy['http-opts']).toEqual({
      path: ['/transport'],
    });
    expect(result.rejected).toHaveLength(4);
    expect(result.rejected.map((item) => item.fp).sort()).toEqual([
      'missing',
      'port',
      'private',
      'type',
    ]);
  });

  it('域名不解析，直接进入后续阶段', async () => {
    const items = [
      { fp: 'a', proxy: proxy('a', 1, { server: 'cache.example.com' }) },
      { fp: 'b', proxy: proxy('b', 2, { server: 'cache.example.com' }) },
    ];
    const result = await l0Filter(items, { concurrency: 2 });
    expect(result.accepted).toHaveLength(2);
    expect(result.rejected).toEqual([]);
  });

  it('识别内网/保留地址', () => {
    expect(isBlockedAddress('10.1.2.3')).toBe(true);
    expect(isBlockedAddress('192.168.1.1')).toBe(true);
    expect(isBlockedAddress('172.20.0.1')).toBe(true);
    expect(isBlockedAddress('127.0.0.1')).toBe(true);
    expect(isBlockedAddress('::1')).toBe(true);
    expect(isBlockedAddress('fc00::1')).toBe(true);
    expect(isBlockedAddress('93.184.216.34')).toBe(false);
  });
});

describe('L1 TCP filter', () => {
  it('TCP 节点逐个探测、UDP 跳过', async () => {
    const calls: number[] = [];
    const result = await l1Filter(
      [
        { fp: 'tcp', proxy: proxy('tcp', 1) },
        {
          fp: 'udp',
          proxy: {
            name: 'udp',
            type: 'hysteria2',
            server: 'udp.example.com',
            port: 2,
            password: 'p',
          },
        },
        { fp: 'tcp2', proxy: proxy('tcp2', 2) },
      ],
      {
        concurrency: 2,
        connect: async (_host, port) => {
          calls.push(port);
          return port * 10;
        },
      }
    );
    expect(result.next.map((item) => item.fp).sort()).toEqual([
      'tcp',
      'tcp2',
      'udp',
    ]);
    expect(calls.sort((a, b) => a - b)).toEqual([1, 2]);
    expect(result.outcomes.find((item) => item.fp === 'udp')?.skipped).toBe(
      true
    );
  });

  it('同 server 的不同端口都独立探测，不再用代表端口跳过其余端口', async () => {
    let calls = 0;
    const result = await l1Filter(
      [
        { fp: 'a', proxy: proxy('a', 1, { server: 'same.example.com' }) },
        { fp: 'b', proxy: proxy('b', 2, { server: 'same.example.com' }) },
        { fp: 'c', proxy: proxy('c', 3, { server: 'same.example.com' }) },
      ],
      {
        concurrency: 2,
        connect: async () => {
          calls++;
          throw new Error('closed');
        },
      }
    );
    expect(calls).toBe(3);
    expect(result.next).toEqual([]);
    expect(result.outcomes.every((item) => !item.ok)).toBe(true);
  });
});

describe('L2 batching', () => {
  it('按 batchSize 分批并保持输入顺序', async () => {
    const items = Array.from({ length: 5 }, (_, index) => ({
      fp: `f${index}`,
      proxy: proxy(`p${index}`, index + 1),
    }));
    const batches: number[] = [];
    const results = await l2Test(
      items,
      {
        mihomoPath: 'fake',
        url: 'https://test.example/204',
        timeoutMs: 100,
        concurrency: 2,
        instances: 2,
        batchSize: 2,
      },
      {
        test: async (proxies) => {
          batches.push(proxies.length);
          return proxies.map((_proxy, index) => ({
            ok: true,
            latency: 10 + index,
          }));
        },
      }
    );
    expect(batches.sort((a, b) => a - b)).toEqual([1, 2, 2]);
    expect(results.map((item) => item.fp)).toEqual([
      'f0',
      'f1',
      'f2',
      'f3',
      'f4',
    ]);
    expect(results.map((item) => item.latency)).toEqual([10, 11, 10, 11, 10]);
  });

  it('group delay 的单批节点数不超过 concurrency', async () => {
    const items = Array.from({ length: 5 }, (_, index) => ({
      fp: `f${index}`,
      proxy: proxy(`p${index}`, index + 1),
    }));
    const batches: number[] = [];
    let fallback: boolean | undefined;
    await l2Test(
      items,
      {
        mihomoPath: 'fake',
        url: 'https://test.example/204',
        timeoutMs: 100,
        concurrency: 2,
        instances: 1,
        batchSize: 800,
        groupDelay: true,
        groupDelayFallback: true,
      },
      {
        test: async (proxies, options) => {
          batches.push(proxies.length);
          fallback = options.testConfig?.groupDelayFallback;
          return proxies.map(() => ({ ok: true, latency: 10 }));
        },
      }
    );

    expect(batches.sort((a, b) => a - b)).toEqual([1, 2, 2]);
    expect(fallback).toBe(true);
  });

  it('groupBatchCap=false 时保留配置的单批大小', async () => {
    const items = Array.from({ length: 5 }, (_, index) => ({
      fp: `f${index}`,
      proxy: proxy(`p${index}`, index + 1),
    }));
    const batches: number[] = [];
    await l2Test(
      items,
      {
        mihomoPath: 'fake',
        url: 'https://test.example/204',
        timeoutMs: 100,
        concurrency: 2,
        instances: 1,
        batchSize: 800,
        groupDelay: true,
        groupBatchCap: false,
      },
      {
        test: async (proxies) => {
          batches.push(proxies.length);
          return proxies.map(() => ({ ok: true, latency: 10 }));
        },
      }
    );

    expect(batches).toEqual([5]);
  });
});

describe('guard and scoring', () => {
  it('金丝雀只选长期稳定节点，失败率超阈值则环境异常', () => {
    const selected = pickCanaries(
      [
        state('good', { delayEwma: 20 }),
        state('slower', { delayEwma: 200 }),
        state('bad', { failStreak: 1 }),
        state('new', { testCnt: 0, lastOk: null }),
      ],
      2
    );
    expect(selected.map((item) => item.fp)).toEqual(['good', 'slower']);
    const verdict = canaryVerdict(
      [{ ok: false }, { ok: true }, { ok: false }],
      0.5
    );
    expect(verdict.failureRate).toBeCloseTo(2 / 3);
    expect(verdict.environmentOk).toBe(false);
    expect(
      canaryVerdict(
        [{ ok: false }, { ok: true }, { ok: true, skipped: true }],
        0.5
      ).environmentOk
    ).toBe(true);
  });

  it('漂移超阈值时下一轮放大抽样比例', () => {
    const next = nextDriftState(0.08, [{ ok: false }, { ok: true }], 0.2, 100);
    expect(next.escalated).toBe(true);
    expect(next.ratio).toBeCloseTo(0.24);
    expect(next.failureRate).toBe(0.5);
  });

  it('EWMA 与评分档：l2 默认 latency，balanced/speed 按速度数据处理', () => {
    expect(ewma(null, 100)).toBe(100);
    expect(ewma(100, 200)).toBeCloseTo(130);
    expect(delayScore(2500)).toBeCloseTo(0.5);
    expect(delayScore(null)).toBe(0);
    expect(speedScore(null)).toBe(0.5);
    const noSpeed = state('s', {
      okCnt: 5,
      testCnt: 5,
      delayEwma: 2500,
    });
    expect(scoreNode(noSpeed)).toBeCloseTo((0.4 + 0.15) / 0.7);
    expect(scoreNode(noSpeed, 'latency')).toBeCloseTo((0.4 + 0.15) / 0.7);
    expect(scoreNode(noSpeed, 'balanced')).toBeCloseTo(0.7);
    expect(scoreNode(noSpeed, 'speed')).toBeCloseTo((0.4 + 0.15) / 0.7);

    const withSpeed = state('s', {
      okCnt: 5,
      testCnt: 5,
      delayEwma: 2500,
      speedEwma: 5_000_000,
    });
    expect(scoreNode(withSpeed, 'speed')).toBeCloseTo(0.2 + 0.25 + 0.15);
  });

  it('latencyConfidence 按 failStreak 衰减，成功归零后恢复', () => {
    const base = state('c', { failStreak: 0, lastOk: 0 });
    expect(latencyConfidence(base)).toBe(1);
    expect(latencyConfidence({ ...base, lastOk: null })).toBe(0);
    expect(latencyConfidence({ ...base, failStreak: 1 })).toBe(0.5);
    expect(latencyConfidence({ ...base, failStreak: 2 })).toBe(0.2);
    expect(latencyConfidence({ ...base, failStreak: 3 })).toBe(0);
    expect(latencyConfidence({ ...base, failStreak: 8 })).toBe(0);

    // lastOk 年龄：TTL 1 小时，已过 30 分钟 -> freshness 0.5
    expect(
      latencyConfidence(base, { now: 1800, resultTtlHours: 1 })
    ).toBeCloseTo(0.5);
    expect(
      latencyConfidence(
        { ...base, failStreak: 1 },
        { now: 1800, resultTtlHours: 1 }
      )
    ).toBeCloseTo(0.25);
    expect(latencyConfidence(base, { now: 4000, resultTtlHours: 1 })).toBe(0);
  });

  it('失败后旧延迟分数按置信度衰减', () => {
    const fresh = state('f', {
      okCnt: 5,
      testCnt: 5,
      delayEwma: 2500,
      failStreak: 0,
      lastOk: 1000,
    });
    const latency = (failStreak: number) =>
      scoreNode({ ...fresh, failStreak }, 'latency', {
        now: 1000,
        resultTtlHours: 12,
      });
    expect(latency(0)).toBeCloseTo((0.4 + 0.15) / 0.7);
    expect(latency(1)).toBeCloseTo((0.4 + 0.075) / 0.7);
    expect(latency(2)).toBeCloseTo((0.4 + 0.03) / 0.7);
    expect(latency(3)).toBeCloseTo(0.4 / 0.7);
  });
});

describe('exportAvailable', () => {
  it('只导出 TTL 内可用节点，按分数排序', async () => {
    const dir = await tempDir();
    const store = new MemoryNodeStore();
    await store.load();
    store.upsertMany(
      [
        { fp: 'fresh', raw: proxy('fresh') },
        { fp: 'old', raw: proxy('old') },
        { fp: 'dead', raw: proxy('dead') },
      ],
      100
    );
    store.update('fresh', {
      lastOk: 4900,
      lastTest: 4900,
      testCnt: 5,
      okCnt: 5,
      delayEwma: 20,
    });
    store.update('old', {
      lastOk: 0,
      lastTest: 0,
      testCnt: 5,
      okCnt: 5,
      delayEwma: 20,
    });
    store.update('dead', {
      lastOk: 4900,
      lastTest: 4900,
      testCnt: 5,
      okCnt: 0,
      failStreak: 3,
    });
    const result = await exportAvailable(store, {
      dir,
      now: 5000,
      resultTtlHours: 1,
    });
    expect(result.count).toBe(1);
    expect(result.scoreProfile).toBe('latency');
    expect(result.scoreVersion).toBe(2);
    expect(result.missing).toBe(1);
    expect(result.measured).toBe(0);
    const yaml = load(await readFile(result.yamlFile, 'utf8')) as {
      proxies: Array<{ name: string }>;
    };
    expect(yaml.proxies.map((item) => item.name)).toEqual(['fresh']);
    const json = JSON.parse(await readFile(result.jsonFile, 'utf8')) as {
      count: number;
      scoreProfile: string;
      scoreVersion: number;
      speedSource: { measured: number; missing: number };
      latencyConfidence: { average: number; zero: number };
      nodes: Array<{
        scoreProfile: string;
        speedSource: string;
        latencyConfidence: number;
      }>;
    };
    expect(json.count).toBe(1);
    expect(json.scoreProfile).toBe('latency');
    expect(json.scoreVersion).toBe(2);
    expect(json.speedSource).toEqual({ measured: 0, missing: 1 });
    expect(json.nodes[0]?.scoreProfile).toBe('latency');
    expect(json.nodes[0]?.speedSource).toBe('missing');
    expect(json.nodes[0]?.latencyConfidence).toBeGreaterThan(0.9);
    expect(json.latencyConfidence.zero).toBe(0);
    expect(result.averageLatencyConfidence).toBeGreaterThan(0.9);
  });
});

async function writeRunnerConfig(
  dir: string,
  overrides: Record<string, unknown> = {}
): Promise<string> {
  const incremental = {
    scheduler: {
      sampleRatio: 0,
      fullRunEveryHours: 24,
      goneAfterDays: 7,
      resultTtlHours: 12,
    },
    l0: { enabled: false },
    l1: { concurrency: 2 },
    l2: { instances: 1, concurrency: 2 },
    guard: {
      canaryCount: 0,
      canaryFailThreshold: 0.5,
      driftFailureThreshold: 0.2,
      retryTimeoutMs: 5000,
    },
    ...overrides,
  };
  const file = path.join(dir, 'config.yaml');
  await writeFile(
    file,
    [
      'providers:',
      '  - name: p',
      '    type: yaml',
      '    url:',
      '      - https://example.com/a.yaml',
      'outputDir: ./outputs',
      'test:',
      '  mihomoPath: fake-mihomo',
      `incremental: ${JSON.stringify(incremental)}`,
      '',
    ].join('\n'),
    'utf8'
  );
  return file;
}

describe('runIncremental', () => {
  it('读取 nodp，执行 L0-L2，写缓存并导出可用节点', async () => {
    const dir = await tempDir('incremental-run-');
    const config = await writeRunnerConfig(dir);
    const inputDir = path.join(dir, 'inputs');
    const storeDir = path.join(dir, 'store');
    await writeProxyFile(path.join(inputDir, 'a_nodp.yaml'), [
      proxy('a', 1001, { server: 'a.example.com' }),
      proxy('b', 1002, { server: 'b.example.com' }),
      {
        name: 'udp',
        type: 'hysteria2',
        server: 'udp.example.com',
        port: 1003,
        password: 'p',
      },
    ]);

    const deps = {
      resolveMihomo: () => ({ binary: 'fake-mihomo' }),
      connect: async () => 5,
      l2Test: async (proxies: readonly ClashProxy[]) =>
        proxies.map((_proxy, index) => ({ ok: true, latency: 10 + index })),
      random: () => 0.5,
    };
    const summary = await runIncremental({
      config,
      inputDir,
      storeDir,
      lock: false,
      now: 1000,
      deps,
    });
    expect(summary.deduped).toBe(3);
    expect(summary.l1.passed).toBe(2);
    expect(summary.l1.udpSkipped).toBe(1);
    expect(summary.l2.input).toBe(3);
    expect(summary.l2.ok).toBe(3);
    expect(summary.exported).toBe(3);
    expect(summary.timingsMs).toBeDefined();
    expect(summary.timingsMs.prepare).toBeGreaterThanOrEqual(0);
    expect(summary.timingsMs.l0).toBeGreaterThanOrEqual(0);
    expect(summary.timingsMs.l1).toBeGreaterThanOrEqual(0);
    expect(summary.timingsMs.l2).toBeGreaterThanOrEqual(0);
    expect(summary.timingsMs.persistExport).toBeGreaterThanOrEqual(0);
    expect(summary.timingsMs.total).toBeGreaterThanOrEqual(
      summary.timingsMs.l2
    );
    await expect(
      readFile(path.join(storeDir, 'nodes.json'), 'utf8')
    ).resolves.toContain('a.example.com');
    await expect(
      readFile(path.join(storeDir, 'available', 'available.yaml'), 'utf8')
    ).resolves.toContain('name: a');

    await saveDriftState(storeDir, {
      at: 0,
      escalated: true,
      ratio: 0.5,
      failureRate: 1,
      sampled: 10,
    });
    const second = await runIncremental({
      config,
      inputDir,
      storeDir,
      lock: false,
      now: 1001,
      sampleRatio: 0,
      deps,
    });
    expect(second.due).toBe(0);
    expect(second.sampled).toBe(0);
    expect(second.l2.input).toBe(0);
    expect(second.exported).toBe(3);
  });

  it('金丝雀异常时丢弃本轮网络失败记录', async () => {
    const dir = await tempDir('incremental-canary-');
    const config = await writeRunnerConfig(dir, {
      guard: {
        canaryCount: 1,
        canaryFailThreshold: 0,
        driftFailureThreshold: 0.2,
        retryTimeoutMs: 0,
      },
    });
    const inputDir = path.join(dir, 'inputs');
    const storeDir = path.join(dir, 'store');
    const canary = proxy('canary', 2001, { server: 'canary.example.com' });
    const newNode = proxy('new', 2002, { server: 'new.example.com' });
    const canaryFp = fingerprint(canary);
    const newFp = fingerprint(newNode);
    await writeProxyFile(path.join(inputDir, 'a_nodp.yaml'), [newNode]);

    const seed = new JsonNodeStore(storeDir);
    await seed.load();
    seed.upsertMany([{ fp: canaryFp, raw: canary }], 1000);
    seed.update(canaryFp, {
      testCnt: 5,
      okCnt: 5,
      lastTest: 900,
      lastOk: 900,
      failStreak: 0,
      nextTest: 5000,
      delayEwma: 20,
    });
    await seed.flush();

    const summary = await runIncremental({
      config,
      inputDir,
      storeDir,
      lock: false,
      now: 1000,
      deps: {
        resolveMihomo: () => ({ binary: 'fake-mihomo' }),
        connect: async () => 5,
        l2Test: async (proxies: readonly ClashProxy[]) =>
          proxies.map(() => ({ ok: false, error: 'network down' })),
        random: () => 0.5,
      },
    });
    expect(summary.canaries).toBe(1);
    expect(summary.environmentOk).toBe(false);
    expect(summary.l2.failed).toBe(2);

    const loaded = new JsonNodeStore(storeDir);
    await loaded.load();
    expect(loaded.get(newFp)?.failStreak).toBe(0);
    expect(loaded.get(canaryFp)?.failStreak).toBe(0);
  });

  it('mihomo 测试失败时降级 TCP，并继续导出', async () => {
    const dir = await tempDir('incremental-tcp-fallback-');
    const config = await writeRunnerConfig(dir);
    const inputDir = path.join(dir, 'inputs');
    const storeDir = path.join(dir, 'store');
    await writeProxyFile(path.join(inputDir, 'a_nodp.yaml'), [
      proxy('a', 3001, { server: 'a.example.com' }),
      proxy('b', 3002, { server: 'b.example.com' }),
    ]);
    const summary = await runIncremental({
      config,
      inputDir,
      storeDir,
      lock: false,
      now: 1000,
      deps: {
        resolveMihomo: () => ({ binary: 'fake-mihomo' }),
        connect: async () => 5,
        l2Test: async () => {
          throw new Error('mihomo failed');
        },
        tcpTest: async (proxies: readonly ClashProxy[]) =>
          proxies.map(() => ({ ok: true, latency: 7 })),
        random: () => 0.5,
      },
    });
    expect(summary.l2.engine).toBe('tcp');
    expect(summary.l2.ok).toBe(2);
    expect(summary.exported).toBe(2);
  });

  it('L1 advisory 不淘汰失败节点，off 不调用 TCP 探测', async () => {
    const nodes = [
      proxy('a', 4001, { server: 'a.example.com' }),
      proxy('b', 4002, { server: 'b.example.com' }),
    ];

    const advisoryDir = await tempDir('incremental-advisory-');
    const advisoryConfig = await writeRunnerConfig(advisoryDir, {
      l1: { mode: 'advisory', concurrency: 2 },
    });
    const advisoryInput = path.join(advisoryDir, 'inputs');
    const advisoryStore = path.join(advisoryDir, 'store');
    await writeProxyFile(path.join(advisoryInput, 'a_nodp.yaml'), nodes);
    const advisory = await runIncremental({
      config: advisoryConfig,
      inputDir: advisoryInput,
      storeDir: advisoryStore,
      lock: false,
      now: 1000,
      deps: {
        resolveMihomo: () => ({ binary: 'fake-mihomo' }),
        connect: async () => {
          throw new Error('tcp closed');
        },
        l2Test: async (proxies: readonly ClashProxy[]) =>
          proxies.map(() => ({ ok: true, latency: 20 })),
        random: () => 0.5,
      },
    });
    expect(advisory.l1.failed).toBe(2);
    expect(advisory.l2.input).toBe(2);
    expect(advisory.exported).toBe(2);

    const offDir = await tempDir('incremental-l1-off-');
    const offConfig = await writeRunnerConfig(offDir, {
      l1: { mode: 'off', concurrency: 2 },
    });
    const offInput = path.join(offDir, 'inputs');
    const offStore = path.join(offDir, 'store');
    await writeProxyFile(path.join(offInput, 'a_nodp.yaml'), nodes);
    const connect = vi.fn(async () => 5);
    const off = await runIncremental({
      config: offConfig,
      inputDir: offInput,
      storeDir: offStore,
      lock: false,
      now: 1000,
      deps: {
        resolveMihomo: () => ({ binary: 'fake-mihomo' }),
        connect,
        l2Test: async (proxies: readonly ClashProxy[]) =>
          proxies.map(() => ({ ok: true, latency: 20 })),
        random: () => 0.5,
      },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(off.l1.input).toBe(0);
    expect(off.l2.input).toBe(2);
  });

  it('当前 L0 静态拒绝不计入旧预筛状态', () => {
    expect(
      countLegacyPrecheck([
        state('static', {
          lastStage: 'l0',
          lastError: '内网/保留地址: 127.0.0.1',
        }),
        state('port', { lastStage: 'l0', lastError: '端口非法: 0' }),
        state('legacy-l1', {
          lastStage: 'l1',
          lastError: '旧 TCP 预筛失败',
        }),
        state('legacy-l0', {
          lastStage: 'l0',
          lastError: 'DNS 解析失败',
        }),
      ])
    ).toBe(2);
  });
});

describe('drift persistence and meta', () => {
  it('drift.json 可保存并重新加载', async () => {
    const dir = await tempDir();
    const next = nextDriftState(0.08, [{ ok: false }], 0.2, 100);
    await saveDriftState(dir, next);
    expect(await loadDriftState(dir)).toEqual(next);
  });

  it('meta.json 默认 lastFullAt 为 0', async () => {
    const dir = await tempDir();
    expect(await loadMeta(dir)).toEqual({ lastFullAt: 0 });
  });
});
