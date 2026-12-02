import { afterEach, describe, expect, it } from 'vitest';
import { fetchText } from '../src/utils/fetch';
import { clearSingleFlight } from '../src/utils/single-flight';

afterEach(() => {
  clearSingleFlight();
});

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('fetchText single-flight', () => {
  it('同一 URL 的并发请求只调用一次 fetch', async () => {
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      await delay(10);
      return new Response('payload');
    }) as typeof fetch;

    const [a, b] = await Promise.all([
      fetchText('https://example.com/a', { fetchImpl: impl }),
      fetchText('https://example.com/a', { fetchImpl: impl }),
    ]);

    expect(calls).toBe(1);
    expect(a.text).toBe('payload');
    expect(b.text).toBe('payload');
  });

  it('请求结束后不保留缓存，下次调用重新请求', async () => {
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      return new Response(`payload-${calls}`);
    }) as typeof fetch;

    const first = await fetchText('https://example.com/a', { fetchImpl: impl });
    const second = await fetchText('https://example.com/a', {
      fetchImpl: impl,
    });

    expect(calls).toBe(2);
    expect(first.text).toBe('payload-1');
    expect(second.text).toBe('payload-2');
  });

  it('不同 URL、headers 或 fetch 实现不共享进行中的请求', async () => {
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      await delay(10);
      return new Response('payload');
    }) as typeof fetch;
    const otherImpl = (async () => {
      calls += 1;
      await delay(10);
      return new Response('payload');
    }) as typeof fetch;

    await Promise.all([
      fetchText('https://example.com/a', { fetchImpl: impl }),
      fetchText('https://example.com/b', { fetchImpl: impl }),
      fetchText('https://example.com/a', {
        fetchImpl: impl,
        headers: { 'x-key': '1' },
      }),
      fetchText('https://example.com/a', { fetchImpl: otherImpl }),
    ]);

    expect(calls).toBe(4);
  });
});
