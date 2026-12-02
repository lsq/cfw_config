import { describe, expect, it } from 'vitest';
import { mergeCandidates, normalizeProxyUrl } from '../src/middleware/github-proxy/normalize';

describe('normalizeProxyUrl', () => {
  it('补 https、去末尾斜杠、域名小写', () => {
    expect(normalizeProxyUrl('GH.DPIK.top')).toBe('https://gh.dpik.top');
    expect(normalizeProxyUrl('https://Git.YYLX.win/')).toBe('https://git.yylx.win');
    expect(normalizeProxyUrl('  https://a.com///  ')).toBe('https://a.com');
  });
  it('保留端口和路径前缀，去掉 query/hash', () => {
    expect(normalizeProxyUrl('http://a.com:8080/gh/?x=1#y')).toBe('http://a.com:8080/gh');
  });
  it('非法输入返回 null', () => {
    expect(normalizeProxyUrl('')).toBeNull();
    expect(normalizeProxyUrl('ftp://a.com')).toBeNull();
    expect(normalizeProxyUrl('http://')).toBeNull();
  });
});

describe('mergeCandidates', () => {
  it('同一 URL 合并并保留所有来源', () => {
    const m = mergeCandidates([
      { url: 'a.com', source: 's1' },
      { url: 'https://A.com/', source: 's2' },
      { url: 'b.com', source: 's1' },
    ]);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ url: 'https://a.com', sources: ['s1', 's2'] });
  });
  it('状态：任一 ok 则 ok；否则有 failed 则 failed', () => {
    const m = mergeCandidates([
      { url: 'a.com', source: 's1', apiStatus: 'failed' },
      { url: 'a.com', source: 's2', apiStatus: 'ok' },
      { url: 'b.com', source: 's1', apiStatus: 'failed' },
      { url: 'c.com', source: 's1' },
    ]);
    expect(m.find((x) => x.url === 'https://a.com')?.apiStatus).toBe('ok');
    expect(m.find((x) => x.url === 'https://b.com')?.apiStatus).toBe('failed');
    expect(m.find((x) => x.url === 'https://c.com')?.apiStatus).toBeUndefined();
  });
  it('apiLatency 取最小值，丢弃非法 URL', () => {
    const m = mergeCandidates([
      { url: 'a.com', source: 's1', apiLatency: 300 },
      { url: 'a.com', source: 's2', apiLatency: 120 },
      { url: 'ftp://x', source: 's1' },
    ]);
    expect(m).toHaveLength(1);
    expect(m[0]!.apiLatency).toBe(120);
  });
});
