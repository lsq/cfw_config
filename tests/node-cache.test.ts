import { describe, expect, it } from 'vitest';
import type { Config } from '../src/config/schema';
import { dedupeKey } from '../src/dedupe';
import { nodeCacheKey, nodeTestHash } from '../src/tester/node-cache';
import type { ClashProxy } from '../src/types';

function proxy(overrides: Partial<ClashProxy> = {}): ClashProxy {
  return {
    name: 'n',
    type: 'ss',
    server: 'Example.com',
    port: 443,
    cipher: 'aes-128-gcm',
    password: 'p',
    ...overrides,
  };
}

describe('node cache key', () => {
  it('直接复用去重 key，忽略名称和测速无关字段', () => {
    const base = proxy();
    const changed: ClashProxy = proxy({
      name: 'other',
      server: 'EXAMPLE.COM',
      cipher: 'chacha20-poly1305',
      'client-fingerprint': 'chrome',
    });

    expect(nodeCacheKey(base)).toBe(dedupeKey(base));
    expect(nodeCacheKey(changed)).toBe(nodeCacheKey(base));
  });

  it('ws path 不同视为不同节点', () => {
    const a = proxy({
      network: 'ws',
      'ws-opts': { path: '/a' },
    });
    const b = proxy({
      network: 'ws',
      'ws-opts': { path: '/b' },
    });

    expect(nodeCacheKey(a)).not.toBe(nodeCacheKey(b));
  });

  it('nodeTestHash 只看 URL 和超时，不看 mihomo 路径', () => {
    const test: Config['test'] = {
      engine: 'mihomo',
      mihomoPath: '/a/mihomo',
      mihomoPaths: { windows: [], linux: [] },
      url: 'https://test.example/204',
      timeout: 5000,
      concurrency: 50,
      cacheFingerprint: true,
    };

    const movedPath: Config['test'] = {
      ...test,
      mihomoPath: '/b/mihomo',
      mihomoPaths: { windows: ['C:/mihomo.exe'], linux: [] },
    };
    const otherUrl: Config['test'] = {
      ...test,
      url: 'https://test.example/205',
    };
    const otherTimeout: Config['test'] = { ...test, timeout: 8000 };

    expect(nodeTestHash(movedPath)).toBe(nodeTestHash(test));
    expect(nodeTestHash(otherUrl)).not.toBe(nodeTestHash(test));
    expect(nodeTestHash(otherTimeout)).not.toBe(nodeTestHash(test));
  });
});
