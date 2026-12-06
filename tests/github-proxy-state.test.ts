import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getRankedGithubProxies } from '../src/middleware/github-proxy';
import { GithubProxyCache } from '../src/middleware/github-proxy/cache';
import {
  applyProxyFailure,
  applyProxySuccess,
  isProxyFresh,
  newProxyState,
  pickProxyCanaries,
  proxyLatencyConfidence,
  proxyScore,
  rankProxyStates,
  selectGoneProxies,
  touchProxyState,
  type ProxyState,
} from '../src/middleware/github-proxy/state';
import { clearSingleFlight } from '../src/utils/single-flight';

const JSON_API = 'https://api.state.test/list';
const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ghp-state-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  clearSingleFlight();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

const YAML = `
updateInterval: 60000
cacheFile: ./cache.json
latencyTest:
  timeout: 1000
  concurrency: 4
scheduler:
  sampleRatio: 0
  fullRunEveryHours: 24
  goneAfterDays: 7
  resultTtlHours: 12
guard:
  canaryCount: 0
  canaryFailThreshold: 0.5
  retryTimeoutMs: 0
providers:
  - name: json
    type: json
    api: ${JSON_API}
    path: data
    urlField: url
`;

function state(overrides: Partial<ProxyState> = {}): ProxyState {
  return {
    url: 'https://a.example',
    sources: ['json'],
    firstSeen: 0,
    lastSeen: 0,
    lastTest: null,
    lastOk: null,
    testCnt: 0,
    okCnt: 0,
    failStreak: 0,
    delayEwma: null,
    nextTest: 0,
    ...overrides,
  };
}

describe('proxy state 纯函数', () => {
  it('newProxyState 立即到期，touchProxyState 合并来源并刷新 lastSeen', () => {
    const created = newProxyState(
      { url: 'https://a.example', sources: ['config'] },
      100
    );
    expect(created.nextTest).toBe(0);
    expect(created.lastTest).toBeNull();
    expect(created.sources).toEqual(['config']);

    const touched = touchProxyState(
      created,
      { url: 'https://a.example', sources: ['config', 'json'] },
      200
    );
    expect(touched.sources).toEqual(['config', 'json']);
    expect(touched.lastSeen).toBe(200);
    expect(touched.firstSeen).toBe(100);
  });

  it('成功更新 EWMA、清零 failStreak 并推迟 nextTest', () => {
    const prev = state({ lastTest: 0, lastOk: 0, testCnt: 1, okCnt: 1, delayEwma: 1000 });
    const next = applyProxySuccess(prev, 500, 100, () => 0.5);
    expect(next.failStreak).toBe(0);
    expect(next.testCnt).toBe(2);
    expect(next.okCnt).toBe(2);
    // ewma(1000, 500) = 0.3*500 + 0.7*1000 = 850
    expect(next.delayEwma).toBe(850);
    expect(next.lastOk).toBe(100);
    // 成功率 100% -> HOT，基准 1h，抖动 0.5 -> 1.0x
    expect(next.nextTest).toBe(100 + 3600);
  });

  it('失败不改 delayEwma，只增加 failStreak 并退避', () => {
    const prev = state({ lastTest: 0, lastOk: 0, testCnt: 2, okCnt: 2, delayEwma: 500, failStreak: 0 });
    const next = applyProxyFailure(prev, 'HTTP 502', 100, () => 0.5);
    expect(next.delayEwma).toBe(500);
    expect(next.failStreak).toBe(1);
    expect(next.lastError).toBe('HTTP 502');
    // failStreak 1 -> 基准 6h
    expect(next.nextTest).toBe(100 + 6 * 3600);

    const dead = applyProxyFailure(
      { ...next, failStreak: 3 },
      'timeout',
      200,
      () => 0.5
    );
    expect(dead.failStreak).toBe(4);
    // failStreak 4 -> min(24h * 2^1, 7d) = 48h
    expect(dead.nextTest).toBe(200 + 48 * 3600);
  });

  it('isProxyFresh / latencyConfidence 尊重 TTL 与 failStreak', () => {
    const fresh = state({ lastOk: 1000, failStreak: 0 });
    expect(isProxyFresh(fresh, 1000, 12)).toBe(true);
    expect(isProxyFresh(fresh, 1000 + 13 * 3600, 12)).toBe(false);

    expect(proxyLatencyConfidence(fresh, { now: 1000, resultTtlHours: 12 })).toBe(1);
    // failStreak 2 -> 0.2
    expect(
      proxyLatencyConfidence(
        { ...fresh, failStreak: 2 },
        { now: 1000, resultTtlHours: 12 }
      )
    ).toBe(0.2);
    // failStreak >= 3 -> 0
    expect(
      proxyLatencyConfidence(
        { ...fresh, failStreak: 3 },
        { now: 1000, resultTtlHours: 12 }
      )
    ).toBe(0);
    // lastOk 为 null -> 0
    expect(
      proxyLatencyConfidence(state(), { now: 1000, resultTtlHours: 12 })
    ).toBe(0);
  });

  it('rankProxyStates 按 score 降序，过滤 TTL 外与 DEAD 代理', () => {
    // now = 1 天后：lastOk = 0 的代理已超出 12h TTL
    const ctx = { now: 86400, resultTtlHours: 12 };
    const stable = state({
      url: 'https://stable.example',
      lastTest: 80_000,
      lastOk: 80_000,
      testCnt: 10,
      okCnt: 10,
      delayEwma: 800,
    });
    const fastButFlaky = state({
      url: 'https://flaky.example',
      lastTest: 80_000,
      lastOk: 80_000,
      testCnt: 10,
      okCnt: 5,
      delayEwma: 100,
    });
    const expired = state({
      url: 'https://expired.example',
      lastTest: 0,
      lastOk: 0,
      testCnt: 5,
      okCnt: 5,
      delayEwma: 50,
    });
    const dead = state({
      url: 'https://dead.example',
      lastTest: 80_000,
      lastOk: 80_000,
      testCnt: 5,
      okCnt: 5,
      failStreak: 3,
      delayEwma: 50,
    });

    const ranked = rankProxyStates([stable, fastButFlaky, expired, dead], ctx);
    expect(ranked.map((p) => p.url)).toEqual([
      'https://stable.example',
      'https://flaky.example',
    ]);
    // 稳定的分数更高：stability 0.4 权重大于延迟优势
    expect(proxyScore(stable, ctx)).toBeGreaterThan(
      proxyScore(fastButFlaky, ctx)
    );
    expect(ranked[0]!.sources).toEqual(['json']);
  });

  it('selectGoneProxies 按 goneAfterDays 清理', () => {
    const keep = state({ url: 'https://keep.example', lastSeen: 8 * 86400 });
    const gone = state({ url: 'https://gone.example', lastSeen: 0 });
    const result = selectGoneProxies([keep, gone], 8 * 86400 + 1, 7);
    expect(result).toEqual(['https://gone.example']);
  });

  it('pickProxyCanaries 只挑长期稳定的代理并按分数降序', () => {
    const ctx = { now: 10_000, resultTtlHours: 12 };
    const good = state({
      url: 'https://good.example',
      lastTest: 9_000,
      lastOk: 9_000,
      testCnt: 4,
      okCnt: 4,
      delayEwma: 500,
    });
    const better = state({
      url: 'https://better.example',
      lastTest: 9_000,
      lastOk: 9_000,
      testCnt: 4,
      okCnt: 4,
      delayEwma: 100,
    });
    const flaky = state({
      url: 'https://flaky.example',
      lastTest: 9_000,
      lastOk: 9_000,
      testCnt: 4,
      okCnt: 2,
      delayEwma: 50,
    });
    const newOne = state({ url: 'https://new.example' });

    const canaries = pickProxyCanaries([good, better, flaky, newOne], 2, ctx);
    expect(canaries.map((s) => s.url)).toEqual([
      'https://better.example',
      'https://good.example',
    ]);
    expect(pickProxyCanaries([good], 0, ctx)).toEqual([]);
  });
});

describe('GithubProxyCache v2', () => {
  it('v1 缓存迁移：entries/latency 保留，proxies 从 latency 反推', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        entries: {
          k: { at: 1000, items: [{ url: 'https://a.example', source: 'json' }] },
        },
        latency: {
          lk: {
            at: 2000,
            proxies: [
              {
                url: 'https://a.example',
                latency: 300,
                source: 'json',
                sources: ['json'],
              },
            ],
          },
        },
      }),
      'utf8'
    );

    const cache = new GithubProxyCache(file);
    await cache.load();

    expect(cache.get('k', 1000, 60_000)?.items).toHaveLength(1);
    expect(cache.getLatency('lk', 2000, 60_000)?.proxies).toHaveLength(1);

    const proxy = cache.getProxyState('https://a.example');
    expect(proxy).toMatchObject({
      url: 'https://a.example',
      sources: ['json'],
      // v1 的 at 是毫秒，迁移后统一为秒
      lastOk: 2,
      lastTest: 2,
      firstSeen: 2,
      lastSeen: 2,
      testCnt: 1,
      okCnt: 1,
      failStreak: 0,
      delayEwma: 300,
      // 迁移后立即到期，首轮重新实测
      nextTest: 0,
    });

    await cache.setProxyState({ ...proxy!, nextTest: 9999 });
    await cache.flush();

    const raw = JSON.parse(await readFile(file, 'utf8'));
    expect(raw.version).toBe(2);
    expect(raw.proxies['https://a.example'].nextTest).toBe(9999);
    expect(raw.meta.scoreVersion).toBeGreaterThan(0);
  });

  it('flush 后 GONE 删除不会被磁盘旧条目复活', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');

    const writer = new GithubProxyCache(file);
    await writer.load();
    writer.setProxyState(state({ url: 'https://gone.example', lastSeen: 10 }));
    await writer.flush();

    const reader = new GithubProxyCache(file);
    await reader.load();
    expect(reader.getProxyState('https://gone.example')).toBeDefined();
    reader.deleteProxyStates(['https://gone.example']);
    await reader.flush();

    const raw = JSON.parse(await readFile(file, 'utf8'));
    expect(raw.proxies['https://gone.example']).toBeUndefined();
  });
});

describe('getRankedGithubProxies 增量轮次', () => {
  function makeFetch(latencyDelayMs = 0) {
    const calls: string[] = [];
    const impl = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url === JSON_API) {
        return new Response(
          JSON.stringify({
            data: [
              { url: 'https://fast.example' },
              { url: 'https://slow.example' },
            ],
          })
        );
      }
      if (url.startsWith('https://fast.example/')) {
        if (latencyDelayMs > 0)
          await new Promise((r) => setTimeout(r, latencyDelayMs));
        return new Response('node_modules\n');
      }
      if (url.startsWith('https://slow.example/')) {
        return new Response('node_modules\n');
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    return { impl, calls };
  }

  it('未到期代理不重测，结果仍来自持久状态；force 时全量重测', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(file, YAML, 'utf8');
    const { impl, calls } = makeFetch();
    let clock = 5_000_000;

    const first = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
    });
    expect(first.map((p) => p.url).sort()).toEqual([
      'https://fast.example',
      'https://slow.example',
    ]);

    // 推进 30 分钟：latency 缓存已过期（60s），但 nextTest 未到（HOT 间隔 1h ±20%）
    calls.length = 0;
    clock += 30 * 60 * 1000;
    const second = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
    });
    expect(second.map((p) => p.url).sort()).toEqual([
      'https://fast.example',
      'https://slow.example',
    ]);
    expect(
      calls.some((url) => url.startsWith('https://fast.example/'))
    ).toBe(false);

    calls.length = 0;
    const forced = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
      force: true,
    });
    expect(forced).toHaveLength(2);
    expect(
      calls.some((url) => url.startsWith('https://fast.example/'))
    ).toBe(true);
  });

  it('失败代理进入退避，连续失败后不再每轮重测', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(file, YAML, 'utf8');
    let clock = 9_000_000;
    let broken = true;
    const calls: string[] = [];
    const impl = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url === JSON_API) {
        return new Response(
          JSON.stringify({ data: [{ url: 'https://flaky.example' }] })
        );
      }
      if (broken) return new Response('bad gateway', { status: 502 });
      return new Response('node_modules\n');
    }) as typeof fetch;

    const first = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
    });
    expect(first).toEqual([]);

    // 失败一次 -> 6h 左右退避；2 小时后不再重测
    calls.length = 0;
    clock += 2 * 3600 * 1000;
    await getRankedGithubProxies(file, { fetchImpl: impl, now: () => clock });
    expect(
      calls.some((url) => url.startsWith('https://flaky.example/'))
    ).toBe(false);

    // 恢复后 force 重测即可重新可用
    broken = false;
    const recovered = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
      force: true,
    });
    expect(recovered.map((p) => p.url)).toEqual(['https://flaky.example']);
  });

  it('金丝雀失败率超阈值时丢弃本轮失败记录', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      file,
      YAML.replace('canaryCount: 0', 'canaryCount: 1').replace(
        'retryTimeoutMs: 0',
        'retryTimeoutMs: 0'
      ),
      'utf8'
    );
    const clock = 20_000_000;

    // 第一轮：全部成功，建立初始状态
    const okImpl = (async (input: unknown) => {
      const url = String(input);
      if (url === JSON_API) {
        return new Response(
          JSON.stringify({
            data: [{ url: 'https://a.example' }, { url: 'https://b.example' }],
          })
        );
      }
      return new Response('node_modules\n');
    }) as typeof fetch;

    const first = await getRankedGithubProxies(file, {
      fetchImpl: okImpl,
      now: () => clock,
    });
    expect(first).toHaveLength(2);

    // 第二轮再成功一次：testCnt >= 2 才够格当金丝雀
    await getRankedGithubProxies(file, {
      fetchImpl: okImpl,
      now: () => clock,
      force: true,
    });

    // 第三轮：环境整体挂掉（金丝雀也失败）-> 失败记录不落盘，仍输出上一轮结果
    const downImpl = (async (input: unknown) => {
      const url = String(input);
      if (url === JSON_API) {
        return new Response(
          JSON.stringify({
            data: [{ url: 'https://a.example' }, { url: 'https://b.example' }],
          })
        );
      }
      return new Response('bad gateway', { status: 502 });
    }) as typeof fetch;

    const second = await getRankedGithubProxies(file, {
      fetchImpl: downImpl,
      now: () => clock + 2 * 3600 * 1000,
      force: true,
    });
    expect(second.map((p) => p.url).sort()).toEqual([
      'https://a.example',
      'https://b.example',
    ]);

    const cache = new GithubProxyCache(path.join(dir, 'cache.json'));
    await cache.load();
    for (const url of ['https://a.example', 'https://b.example']) {
      const s = cache.getProxyState(url)!;
      expect(s.failStreak).toBe(0);
    }
  });
});
