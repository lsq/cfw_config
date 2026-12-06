import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getRankedGithubProxies } from '../src/middleware/github-proxy';
import { clearSingleFlight } from '../src/utils/single-flight';

const JSON_API = 'https://api.cache.test/list';
const TS_RAW = 'https://raw.githubusercontent.com/o/r/main/nodes.ts';

const YAML = `
updateInterval: 60000
cacheFile: ./cache.json
latencyTest:
  timeout: 1000
  concurrency: 2
providers:
  - name: json
    type: json
    api: ${JSON_API}
    path: data
    urlField: url
    statusField: status
    okValues: [ok]
  - name: ts
    type: ts-array
    api: https://github.com/o/r/blob/main/nodes.ts
    export: PROXY_NODES
    urlField: value
`;

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ghp-middleware-cache-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  clearSingleFlight();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

function makeFetch(latencyDelayMs = 0) {
  const calls: string[] = [];
  const impl = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);

    if (url === JSON_API) {
      return new Response(
        JSON.stringify({
          data: [{ url: 'https://json-proxy.example', status: 'ok' }],
        })
      );
    }
    if (url === TS_RAW) {
      return new Response(
        'export const PROXY_NODES = [{ value: "ts-proxy.example" }];'
      );
    }
    if (
      url.startsWith('https://json-proxy.example/') ||
      url.startsWith('https://ts-proxy.example/')
    ) {
      if (latencyDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, latencyDelayMs));
      }
      return new Response('node_modules\n');
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  return { impl, calls };
}

describe('getRankedGithubProxies source cache', () => {
  it('updateInterval 内复用 JSON/ts 结果，过期后重新请求', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(file, YAML, 'utf8');

    const { impl, calls } = makeFetch();
    let clock = 1_000_000;

    const first = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
    });
    expect(first.map((p) => p.url).sort()).toEqual([
      'https://json-proxy.example',
      'https://ts-proxy.example',
    ]);
    expect(calls).toContain(JSON_API);
    expect(calls).toContain(TS_RAW);

    calls.length = 0;
    const second = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
    });
    expect(second).toHaveLength(2);
    expect(calls).not.toContain(JSON_API);
    expect(calls).not.toContain(TS_RAW);
    expect(calls).toEqual([]);

    calls.length = 0;
    clock += 60_001;
    const third = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
    });
    expect(third).toHaveLength(2);
    expect(calls).toContain(JSON_API);
    expect(calls).toContain(TS_RAW);
    // 源缓存与 latency 缓存同时过期，但代理未到 nextTest：不再全量重测，
    // 结果仍来自持久状态（lastOk 在 TTL 内）。
    expect(
      calls.some((url) => url.startsWith('https://json-proxy.example/'))
    ).toBe(false);
    expect(
      calls.some((url) => url.startsWith('https://ts-proxy.example/'))
    ).toBe(false);

    // --force 等价于全量校准：忽略 nextTest，本轮重测
    calls.length = 0;
    const forced = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => clock,
      force: true,
    });
    expect(forced).toHaveLength(2);
    expect(
      calls.some((url) => url.startsWith('https://json-proxy.example/'))
    ).toBe(true);
    expect(
      calls.some((url) => url.startsWith('https://ts-proxy.example/'))
    ).toBe(true);
  });

  it('同一进程内并发调用共享同一次测速', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(file, YAML, 'utf8');

    const { impl, calls } = makeFetch(20);
    const clock = 2_000_000;

    const [first, second] = await Promise.all([
      getRankedGithubProxies(file, { fetchImpl: impl, now: () => clock }),
      getRankedGithubProxies(file, { fetchImpl: impl, now: () => clock }),
    ]);

    expect(first).toEqual(second);
    const latencyCalls = calls.filter(
      (url) =>
        url.startsWith('https://json-proxy.example/') ||
        url.startsWith('https://ts-proxy.example/')
    );
    expect(latencyCalls).toHaveLength(2);
  });

  it('缓存锁超时只记录警告，不影响代理结果', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(file, YAML, 'utf8');
    await writeFile(
      path.join(dir, 'cache.json.lock'),
      JSON.stringify({ token: 'other', pid: 1, at: Date.now() }),
      'utf8'
    );

    const { impl } = makeFetch();
    const result = await getRankedGithubProxies(file, {
      fetchImpl: impl,
      now: () => 1_000_000,
      cacheOptions: {
        lockTimeoutMs: 80,
        staleLockMs: 60_000,
        lockRetryMs: 15,
      },
    });

    expect(result.map((p) => p.url).sort()).toEqual([
      'https://json-proxy.example',
      'https://ts-proxy.example',
    ]);
  });
});
