import { describe, expect, it } from 'vitest';
import { parseProviderText } from '../src/parser';
import { looksLikeClashYaml, parseClashYaml } from '../src/parser/yaml';
import { parseShareLinks } from '../src/parser/share-links';

const VLESS_LINK =
  'vless://11111111-1111-1111-1111-111111111111@example.com:443?type=tcp&security=none#node';

describe('parseClashYaml', () => {
  it('读取 proxy-providers 下嵌套的 proxies / payload', () => {
    const text = `
proxy-providers:
  one:
    type: http
    proxies:
      - { name: a, type: ss, server: a.example.com, port: 443, password: p1 }
  two:
    payload:
      - { name: b, type: vmess, server: b.example.com, port: 443, uuid: u1 }
`;
    expect(parseClashYaml(text).map((p) => p.name)).toEqual(['a', 'b']);
  });

  it('looksLikeClashYaml 识别多种顶层写法', () => {
    expect(looksLikeClashYaml('proxies: []')).toBe(true);
    expect(looksLikeClashYaml('Proxy: []')).toBe(true);
    expect(looksLikeClashYaml('payload: []')).toBe(true);
    expect(looksLikeClashYaml('proxy-providers: {}')).toBe(true);
    expect(looksLikeClashYaml('- name: node')).toBe(true);
  });
});

describe('parseProviderText', () => {
  it('yaml 类型解析失败时回退到分享链接', () => {
    const text = `${VLESS_LINK}\nbroken: [unclosed`;
    const result = parseProviderText('yaml', text);
    expect(result.proxies).toHaveLength(1);
  });
});

describe('parseShareLinks', () => {
  it('base64 订阅先解码，skipped 不应把 base64 行误算进去', () => {
    const encoded = Buffer.from(VLESS_LINK, 'utf8').toString('base64');
    const result = parseShareLinks(encoded);
    expect(result.proxies).toHaveLength(1);
    expect(result.skipped).toBe(0);
  });
});
