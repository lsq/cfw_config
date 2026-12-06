import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { getRankedGithubProxies } from '../src/middleware/github-proxy';
import { measureProxy } from '../src/middleware/github-proxy/latency';

const TARGET = 'https://raw.githubusercontent.com/github/gitignore/main/Node.gitignore';
const latencyUrls: string[] = [];
const latencyPrefixes = [
  'https://fast.example/',
  'https://bare.example/',
  'https://config.example/',
  'https://pinned.example/',
  'https://dead.example/',
  'https://slow.example/',
  'https://liar.example/',
];

beforeEach(() => {
  latencyUrls.length = 0;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (s: string, status = 200) => new Response(s, { status });

const fakeFetch = (async (input: unknown) => {
  const raw = String(input);
  const url = raw.replace(/[?&]t=\d+$/, '');
  if (latencyPrefixes.some((prefix) => url.startsWith(prefix))) latencyUrls.push(raw);
  if (url === 'https://api.one/mirrors') {
    return text(
      JSON.stringify({
        mirrors: [
          { base: 'https://fast.example/', status: 'ok', latency: 100 },
          { base: 'https://dead.example/', status: 'failed', latency: 9999 },
          { base: 'https://pinned.example/', status: 'failed', latency: 9999 },
          { base: 'https://slow.example', status: 'ok', latency: 300 },
        ],
      }),
    );
  }
  if (url === 'https://api.two/list') {
    return text(
      JSON.stringify({
        data: [
          { url: 'https://FAST.example', status: 'success' },
          { url: 'https://liar.example', status: 'success' },
        ],
      }),
    );
  }
  if (url === 'https://raw.githubusercontent.com/o/r/main/nodes.ts') {
    return text(`export const PROXY_NODES: Partial<X>[] = [ { label: "c", value: "bare.example" }, ];`);
  }
  if (url === `https://fast.example/${TARGET}`) return text('node_modules\n');
  if (url === `https://bare.example/${TARGET}`) return text('node_modules\n');
  if (url === `https://config.example/${TARGET}`) return text('node_modules\n');
  if (url === `https://pinned.example/${TARGET}`) return text('node_modules\n');
  if (url === `https://dead.example/${TARGET}`) return text('node_modules\n');
  if (url === `https://slow.example/${TARGET}`) {
    await sleep(60);
    return text('node_modules\n');
  }
  if (url === `https://liar.example/${TARGET}`) return text('<html>captcha</html>'); // 200 但内容被改写
  return text('not found', 404);
}) as typeof fetch;

const YAML = `
skipApiFailed: true
latencyTest:
  timeout: 2000
  concurrency: 5
proxies:
  - https://config.example/
  - https://fast.example
  - https://pinned.example/
  - ftp://bad.example
providers:
  - name: one
    type: json
    api: https://api.one/mirrors
    path: mirrors
    urlField: base
    statusField: status
    okValues: [ok]
  - name: two
    type: json
    api: https://api.two/list
    path: data
    urlField: url
    statusField: status
    okValues: [success]
  - name: next
    type: ts-array
    api: https://github.com/o/r/blob/main/nodes.ts
    export: PROXY_NODES
    urlField: value
`;

async function configFile(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ghp-test-'));
  const file = path.join(dir, 'githubProxy.yaml');
  await writeFile(file, YAML, 'utf8');
  return file;
}

describe('getRankedGithubProxies', () => {
  it('合并去重、跳过 API 失败项、剔除内容异常项、按本机延迟升序', async () => {
    const list = await getRankedGithubProxies(await configFile(), { fetchImpl: fakeFetch });
    const urls = list.map((p) => p.url);
    expect(urls).not.toContain('https://dead.example'); // API 标记失败，被跳过
    expect(urls).not.toContain('https://liar.example'); // 200 但内容不符
    expect(urls).not.toContain('ftp://bad.example'); // 非法静态地址被丢弃
    expect([...urls].sort()).toEqual([
      'https://bare.example',
      'https://config.example',
      'https://fast.example',
      'https://pinned.example',
      'https://slow.example',
    ]);
    expect(urls[urls.length - 1]).toBe('https://slow.example'); // 最慢的在最后
    expect(list.find((p) => p.url === 'https://fast.example')).toMatchObject({
      source: 'config',
      sources: ['config', 'one', 'two'],
    });
    expect(list.find((p) => p.url === 'https://pinned.example')!.sources).toEqual(['config', 'one']);
    for (let i = 1; i < list.length; i++) expect(list[i]!.latency >= list[i - 1]!.latency).toBe(true);
  });

  it('本地测速给 target 追加同一轮共用的 t 时间片', async () => {
    await getRankedGithubProxies(await configFile(), { fetchImpl: fakeFetch });

    expect(latencyUrls.length).toBeGreaterThan(0);
    const times = latencyUrls.map((url) => new URL(url).searchParams.get('t'));
    expect(times.every((time) => /^\d+$/.test(time ?? ''))).toBe(true);
    expect(new Set(times).size).toBe(1);
  });

  it('measureProxy 保留其他 query/hash，并覆盖已有的 t', async () => {
    const calls: string[] = [];
    const impl = (async (input: unknown) => {
      calls.push(String(input));
      return text('node_modules\n');
    }) as typeof fetch;

    const result = await measureProxy('https://p.example', {
      target: 'https://raw.githubusercontent.com/o/r/main/README.md?x=1&t=old#section',
      expect: 'node_modules',
      timeout: 100,
      concurrency: 1,
      time: 12345,
      fetchImpl: impl,
    });

    expect(result.ok).toBe(true);
    expect(calls).toEqual([
      'https://p.example/https://raw.githubusercontent.com/o/r/main/README.md?x=1&t=12345#section',
    ]);
  });

  it('skipApiFailed: false 时失败项也参与本机测速', async () => {
    const list = await getRankedGithubProxies(await configFile(), { fetchImpl: fakeFetch, skipApiFailed: false });
    expect(list.map((p) => p.url)).toContain('https://dead.example');
  });

  it('配置 fallback 时，候选为空返回 fallback', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ghp-fallback-'));
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      file,
      `skipApiFailed: true
fallback: https://gh-proxy.org/
latencyTest:
  timeout: 200
  concurrency: 2
providers:
  - name: one
    type: json
    api: https://api.empty/mirrors
    path: mirrors
    urlField: base
    statusField: status
    okValues: [ok]
`,
      'utf8',
    );

    const emptyFetch = (async (input: unknown) => {
      if (String(input) === 'https://api.empty/mirrors')
        return text(JSON.stringify({ mirrors: [{ base: 'https://dead.example', status: 'failed' }] }));
      return text('not found', 404);
    }) as typeof fetch;

    const list = await getRankedGithubProxies(file, { fetchImpl: emptyFetch });
    expect(list).toEqual([
      {
        url: 'https://gh-proxy.org',
        latency: 0,
        source: 'fallback',
        sources: ['fallback'],
        fallback: true,
      },
    ]);
  });

  it('配置 fallback 时，本轮测速全部失败返回 fallback', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ghp-fallback-'));
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      file,
      `skipApiFailed: true
fallback: https://gh-proxy.org
latencyTest:
  timeout: 200
  concurrency: 2
providers:
  - name: one
    type: json
    api: https://api.one/mirrors
    path: mirrors
    urlField: base
    statusField: status
    okValues: [ok]
`,
      'utf8',
    );

    const allFail = (async (input: unknown) => {
      const url = String(input);
      if (url === 'https://api.one/mirrors')
        return text(JSON.stringify({ mirrors: [{ base: 'https://fast.example', status: 'ok' }] }));
      return text('bad gateway', 502);
    }) as typeof fetch;

    const list = await getRankedGithubProxies(file, { fetchImpl: allFail });
    expect(list.map((p) => p.url)).toEqual(['https://gh-proxy.org']);
    expect(list[0]!.fallback).toBe(true);
  });

  it('未配置 fallback 时，候选为空或全部失败返回空数组', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ghp-fallback-'));
    const file = path.join(dir, 'githubProxy.yaml');
    await writeFile(
      file,
      `skipApiFailed: true
latencyTest:
  timeout: 200
  concurrency: 2
providers:
  - name: one
    type: json
    api: https://api.empty/mirrors
    path: mirrors
    urlField: base
    statusField: status
    okValues: [ok]
`,
      'utf8',
    );

    const emptyFetch = (async (input: unknown) => {
      if (String(input) === 'https://api.empty/mirrors')
        return text(JSON.stringify({ mirrors: [{ base: 'https://dead.example', status: 'failed' }] }));
      return text('not found', 404);
    }) as typeof fetch;

    expect(await getRankedGithubProxies(file, { fetchImpl: emptyFetch })).toEqual([]);
  });
});
