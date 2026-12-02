import { describe, expect, it } from 'vitest';
import type { Provider } from '../src/config/schema';
import { planDownloads, remoteFileName, withSuffix } from '../src/downloader/filename';

const P = (name: string, url: string[], type: Provider['type'] = 'yaml'): Provider => ({
  name,
  type,
  url,
  mode: 'normal',
});

describe('remoteFileName', () => {
  it('取还原后 URL 的最后一段，忽略 query/hash', () => {
    expect(remoteFileName('https://gh-proxy.com/raw.githubusercontent.com/a/b/main/source/clash-meta.yaml')).toBe(
      'clash-meta.yaml',
    );
    expect(remoteFileName('https://www.xrayvip.com/free.txt?token=1#x')).toBe('free.txt');
  });
  it('以 / 结尾或没有路径返回 null', () => {
    expect(remoteFileName('https://example.com/sub/')).toBeNull();
    expect(remoteFileName('https://example.com')).toBeNull();
  });
  it('非法字符替换为 _', () => {
    expect(remoteFileName('https://example.com/a%3Ab.txt')).toBe('a_b.txt');
  });
});

describe('withSuffix', () => {
  it('在扩展名前加序号', () => {
    expect(withSuffix('a_x.yaml', 1)).toBe('a_x.1.yaml');
    expect(withSuffix('a_x', 2)).toBe('a_x.2');
  });
});

describe('planDownloads', () => {
  it('name_远程文件名', () => {
    const plan = planDownloads([
      P('fanpx', [
        'https://gh-proxy.com/raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta.yaml',
        'https://gh-proxy.com/raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta-2.yaml',
      ]),
      P('xrayvip', ['https://www.xrayvip.com/free.txt'], 'base64'),
    ]);
    expect(plan.map((p) => p.fileName)).toEqual(['fanpx_clash-meta.yaml', 'fanpx_clash-meta-2.yaml', 'xrayvip_free.txt']);
    expect(plan[2]).toMatchObject({ provider: 'xrayvip', type: 'base64' });
  });
  it('同名文件追加序号', () => {
    const plan = planDownloads([P('a', ['https://x.com/1/s.yaml', 'https://x.com/2/s.yaml', 'https://x.com/3/s.yaml'])]);
    expect(plan.map((p) => p.fileName)).toEqual(['a_s.yaml', 'a_s.1.yaml', 'a_s.2.yaml']);
  });
  it('没有文件名用序号.txt', () => {
    const plan = planDownloads([P('a', ['https://x.com/sub/', 'https://y.com/sub/'])]);
    expect(plan.map((p) => p.fileName)).toEqual(['a_1.txt', 'a_2.txt']);
  });
  it('跨 provider 的碰撞（a + b_x 与 a_b + x）也不会覆盖', () => {
    const plan = planDownloads([P('a', ['https://x.com/b_x.txt']), P('a_b', ['https://x.com/x.txt'])]);
    expect(new Set(plan.map((p) => p.fileName.toLowerCase())).size).toBe(2);
  });
  it('大小写不同也视为重名', () => {
    const plan = planDownloads([P('a', ['https://x.com/S.yaml', 'https://x.com/s.yaml'])]);
    expect(plan.map((p) => p.fileName)).toEqual(['a_S.yaml', 'a_s.1.yaml']);
  });
});
