import { describe, expect, it } from 'vitest';
import {
  compareOutcomes,
  stratifiedSample,
  summarizeOutcomes,
} from '../scripts/compare-l2-group-vs-single.mjs';

function proxy(name: string, type: string) {
  return {
    name,
    type,
    server: `${name}.example`,
    port: 443,
  };
}

describe('compare-l2-group-vs-single.mjs', () => {
  it('按类型比例抽取 200 分层样本且结果可复现', () => {
    const proxies = [
      ...Array.from({ length: 50 }, (_, i) => proxy(`ss-${i}`, 'ss')),
      ...Array.from({ length: 30 }, (_, i) => proxy(`vmess-${i}`, 'vmess')),
      ...Array.from({ length: 20 }, (_, i) => proxy(`trojan-${i}`, 'trojan')),
    ];

    const first = stratifiedSample(proxies, 10, 42);
    const second = stratifiedSample(proxies, 10, 42);

    expect(first).toEqual(second);
    expect(first).toHaveLength(10);
    expect(new Set(first.map((item) => item.name)).size).toBe(10);
    expect(
      first.reduce<Record<string, number>>((acc, item) => {
        acc[item.type] = (acc[item.type] ?? 0) + 1;
        return acc;
      }, {})
    ).toEqual({ ss: 5, trojan: 2, vmess: 3 });
  });

  it('汇总成功、失败和延迟分位数', () => {
    const summary = summarizeOutcomes([
      { fp: 'a', ok: true, latency: 10 },
      { fp: 'b', ok: true, latency: 20 },
      { fp: 'c', ok: true, latency: 30 },
      { fp: 'd', ok: false, error: 'timeout' },
      { fp: 'e', ok: false, skipped: true, error: 'udp' },
    ]);

    expect(summary).toMatchObject({
      total: 5,
      ok: 3,
      failed: 2,
      skipped: 1,
      latency: { count: 3, median: 20, p95: 30, average: 20 },
    });
  });

  it('以逐节点结果为基准统计 group 假阴性', () => {
    const reference = [
      { fp: 'a', type: 'ss', name: 'A', ok: true, latency: 10 },
      { fp: 'b', type: 'ss', name: 'B', ok: true, latency: 20 },
      { fp: 'c', type: 'vmess', name: 'C', ok: false, error: 'timeout' },
    ];
    const arm = [
      { fp: 'a', ok: true, latency: 11 },
      { fp: 'b', ok: false, error: 'all proxies timeout' },
      { fp: 'c', ok: false, error: 'timeout' },
    ];

    const result = compareOutcomes(reference, arm);
    expect(result).toMatchObject({
      bothOk: 1,
      bothFail: 1,
      refOnlyOk: 1,
      armOnlyOk: 0,
      missing: 0,
      comparable: 3,
      falseNegativeRate: 1 / 3,
    });
    expect(result.examples[0]).toMatchObject({
      fp: 'b',
      name: 'B',
      referenceLatency: 20,
      armError: 'all proxies timeout',
    });
  });
});
