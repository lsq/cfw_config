import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonSource } from '../src/config/schema';
import {
  cacheKeyOf,
  GithubProxyCache,
} from '../src/middleware/github-proxy/cache';

const source: JsonSource = {
  name: 'p',
  type: 'json',
  api: 'https://api.example/list',
  path: 'data',
  urlField: 'url',
  okValues: ['ok', 'success'],
  latencyField: 'latency',
};

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ghp-cache-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('GithubProxyCache', () => {
  it('interval 内命中，达到 interval 或 interval=0 时失效', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');
    const key = cacheKeyOf(source);
    const items = [{ url: 'https://a.example', source: 'p' }];

    const cache = new GithubProxyCache(file);
    await cache.load();
    cache.set(key, items, 1000);
    await cache.flush();

    const loaded = new GithubProxyCache(file);
    await loaded.load();
    expect(loaded.get(key, 1099, 100)).toEqual({ items, ageMs: 99 });
    expect(loaded.get(key, 1100, 100)).toBeNull();
    expect(loaded.get(key, 1001, 0)).toBeNull();
  });

  it('缓存文件损坏时不返回旧结果', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');
    await writeFile(file, '{bad', 'utf8');

    const cache = new GithubProxyCache(file);
    await expect(cache.load()).rejects.toThrow(/JSON/);
    expect(cache.get(cacheKeyOf(source), 2000, 1000)).toBeNull();
  });

  it('测速结果按 interval 持久化复用', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');
    const proxies = [
      {
        url: 'https://a.example',
        latency: 120,
        source: 'p',
        sources: ['p'],
      },
    ];

    const cache = new GithubProxyCache(file);
    await cache.load();
    cache.setLatency('latency-key', proxies, 1000);
    await cache.flush();

    const loaded = new GithubProxyCache(file);
    await loaded.load();
    expect(loaded.getLatency('latency-key', 1099, 100)).toEqual({
      proxies,
      ageMs: 99,
    });
    expect(loaded.getLatency('latency-key', 1100, 100)).toBeNull();
    expect(loaded.getLatency('latency-key', 1001, 0)).toBeNull();
  });

  it('两个实例并发写入时保留双方条目', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');
    const keyA = cacheKeyOf({ ...source, name: 'a' });
    const keyB = cacheKeyOf({ ...source, name: 'b' });
    const itemsA = [{ url: 'https://a.example', source: 'a' }];
    const itemsB = [{ url: 'https://b.example', source: 'b' }];

    const first = new GithubProxyCache(file);
    const second = new GithubProxyCache(file);
    await Promise.all([first.load(), second.load()]);
    first.set(keyA, itemsA, 1000);
    second.set(keyB, itemsB, 1000);

    await Promise.all([first.flush(), second.flush()]);

    const reloaded = new GithubProxyCache(file);
    await reloaded.load();
    expect(reloaded.get(keyA, 1001, 1000)?.items).toEqual(itemsA);
    expect(reloaded.get(keyB, 1001, 1000)?.items).toEqual(itemsB);
  });

  it('残留的旧锁文件超过 staleLockMs 后自动恢复', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');
    const lockFile = `${file}.lock`;
    const key = cacheKeyOf(source);
    const items = [{ url: 'https://a.example', source: 'p' }];
    await writeFile(
      lockFile,
      JSON.stringify({ token: 'old', pid: 1, at: 0 }),
      'utf8'
    );
    const past = new Date(Date.now() - 60_000);
    await utimes(lockFile, past, past);

    const cache = new GithubProxyCache(file, {
      lockTimeoutMs: 2000,
      staleLockMs: 1000,
      lockRetryMs: 10,
    });
    await cache.load();
    cache.set(key, items, 1000);
    await cache.flush();

    const reloaded = new GithubProxyCache(file);
    await reloaded.load();
    expect(reloaded.get(key, 1001, 1000)?.items).toEqual(items);
  });

  it('锁被占用时在 lockTimeoutMs 后报错且不删除他人锁', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'cache.json');
    const lockFile = `${file}.lock`;
    const foreign = JSON.stringify({ token: 'other', pid: 1, at: Date.now() });
    await writeFile(lockFile, foreign, 'utf8');

    const cache = new GithubProxyCache(file, {
      lockTimeoutMs: 80,
      staleLockMs: 60_000,
      lockRetryMs: 15,
    });
    await cache.load();
    cache.set(
      cacheKeyOf(source),
      [{ url: 'https://a.example', source: 'p' }],
      1000
    );

    await expect(cache.flush()).rejects.toThrow(/超时/);
    expect(await readFile(lockFile, 'utf8')).toBe(foreign);
  });
});
