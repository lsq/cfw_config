import { describe, expect, it } from 'vitest';
import { applyProxy, blobToRaw, resolveSource } from '../src/utils/github';

describe('resolveSource', () => {
  it('还原带代理前缀的 GitHub 地址（省略协议）', () => {
    expect(
      resolveSource('https://gh-proxy.com/raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta.yaml'),
    ).toEqual({
      kind: 'github',
      url: 'https://raw.githubusercontent.com/snakem982/proxypool/main/source/clash-meta.yaml',
    });
  });
  it('还原带代理前缀的 GitHub 地址（带 https:// 和 https:/）', () => {
    const want = { kind: 'github', url: 'https://raw.githubusercontent.com/a/b/main/x.yaml' };
    expect(resolveSource('https://p.com/https://raw.githubusercontent.com/a/b/main/x.yaml')).toEqual(want);
    expect(resolveSource('https://p.com/https:/raw.githubusercontent.com/a/b/main/x.yaml')).toEqual(want);
  });
  it('代理带路径前缀', () => {
    expect(resolveSource('https://p.com/gh/https://github.com/a/b/releases/download/v1/x.zip')).toEqual({
      kind: 'github',
      url: 'https://github.com/a/b/releases/download/v1/x.zip',
    });
  });
  it('直接的 GitHub 地址原样返回，blob 转 raw', () => {
    expect(resolveSource('https://raw.githubusercontent.com/a/b/main/x.yaml').kind).toBe('github');
    expect(resolveSource('https://github.com/a/b/blob/main/dir/x.yaml')).toEqual({
      kind: 'github',
      url: 'https://raw.githubusercontent.com/a/b/main/dir/x.yaml',
    });
  });
  it('非 GitHub 域名为 other', () => {
    expect(resolveSource('https://www.xrayvip.com/free.txt')).toEqual({
      kind: 'other',
      url: 'https://www.xrayvip.com/free.txt',
    });
  });
  it('github 字样出现在 host 里不误判', () => {
    expect(resolveSource('https://notgithub.com/x.txt').kind).toBe('other');
  });
});

describe('blobToRaw / applyProxy', () => {
  it('blobToRaw', () => {
    expect(blobToRaw('https://github.com/hubporg/ghproxy-next/blob/main/components/nodes.ts')).toBe(
      'https://raw.githubusercontent.com/hubporg/ghproxy-next/main/components/nodes.ts',
    );
    expect(blobToRaw('https://example.com/x')).toBeNull();
  });
  it('applyProxy 去掉代理末尾斜杠', () => {
    expect(applyProxy('https://a.com/', 'https://raw.githubusercontent.com/x')).toBe(
      'https://a.com/https://raw.githubusercontent.com/x',
    );
  });
});
