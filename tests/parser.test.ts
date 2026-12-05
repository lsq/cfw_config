import { describe, expect, it, vi } from 'vitest';
import { parseProviderText } from '../src/parser';
import {
  looksLikeClashYaml,
  parseClashYaml,
  parseClashYamlReport,
} from '../src/parser/yaml';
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
      - { name: a, type: ss, server: a.example.com, port: 443, cipher: aes-128-gcm, password: p1 }
  two:
    payload:
      - { name: b, type: vmess, server: b.example.com, port: 443, uuid: u1 }
`;
    expect(parseClashYaml(text).map((p) => p.name)).toEqual(['a', 'b']);
  });

  it('把 http-opts.path / headers 规范化为 mihomo 要求的数组', () => {
    const text = `
proxies:
  - name: http-node
    type: vless
    server: http.example.com
    port: 443
    uuid: u1
    network: http
    http-opts:
      path: /transport
      headers:
        Host: http.example.com
        X-Test:
          - a
          - b
`;
    const [proxy] = parseClashYaml(text);
    expect(proxy?.['http-opts']).toEqual({
      path: ['/transport'],
      headers: {
        Host: ['http.example.com'],
        'X-Test': ['a', 'b'],
      },
    });
  });

  it('http-opts.path 为空时回退到 /', () => {
    const text = `
proxies:
  - name: http-node
    type: vless
    server: http.example.com
    port: 443
    uuid: u1
    network: http
    http-opts:
      path: ""
`;
    const [proxy] = parseClashYaml(text);
    expect(proxy?.['http-opts']).toEqual({ path: ['/'] });
  });

  it('跳过缺少 mihomo 必填字段的节点', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = `
proxies:
  - { name: bad-ss, type: ss, server: 1.1.1.1, port: 443, cipher: auto }
  - { name: bad-ss-auto, type: ss, server: 1.1.1.9, port: 443, cipher: auto, password: p }
  - { name: good-ss, type: ss, server: 1.1.1.2, port: 443, cipher: aes-128-gcm, password: p }
  - { name: bad-vless, type: vless, server: 1.1.1.3, port: 443 }
  - { name: good-vless, type: vless, server: 1.1.1.4, port: 443, uuid: u }
  - { name: bad-trojan, type: trojan, server: 1.1.1.5, port: 443 }
  - { name: anon-http, type: http, server: 1.1.1.6, port: 8080 }
  - { name: anon-socks5, type: socks5, server: 1.1.1.7, port: 1080 }
  - { name: vmess, type: vmess, server: 1.1.1.8, port: 443, uuid: u }
  - { name: good-ss2022, type: ss, server: 1.1.1.10, port: 443, cipher: 2022-blake3-aes-128-gcm, password: "eCTZsyuW4wZz1MulSky%2Fiw%3D%3D" }
  - { name: bad-ss2022, type: ss, server: 1.1.1.11, port: 443, cipher: 2022-blake3-aes-128-gcm, password: not-base64 }
  - { name: browser-fp, type: trojan, server: 1.1.1.12, port: 443, password: p, fingerprint: chrome }
  - { name: pin-fp, type: trojan, server: 1.1.1.13, port: 443, password: p, fingerprint: df817af6d3b9bd450c6245173355c87352446f7a670d955568e262f6969724a9 }
  - { name: bad-hy2-obfs, type: hysteria2, server: 1.1.1.14, port: 443, password: p, obfs: salamander }
  - { name: good-hy2-obfs, type: hysteria2, server: 1.1.1.15, port: 443, password: p, obfs: salamander, obfs-password: op }
`;
    const proxies = parseClashYaml(text);

    expect(proxies.map((p) => p.name)).toEqual([
      'good-ss',
      'good-vless',
      'anon-http',
      'anon-socks5',
      'vmess',
      'good-ss2022',
      'browser-fp',
      'pin-fp',
      'good-hy2-obfs',
    ]);
    expect(proxies.find((p) => p.name === 'vmess')?.alterId).toBe(0);
    expect(
      proxies.find((p) => p.name === 'good-ss2022')?.password
    ).toBe('eCTZsyuW4wZz1MulSky/iw==');
    const browserFp = proxies.find((p) => p.name === 'browser-fp');
    expect(browserFp?.['client-fingerprint']).toBe('chrome');
    expect(browserFp?.fingerprint).toBeUndefined();
    expect(proxies.find((p) => p.name === 'pin-fp')?.fingerprint).toBe(
      'df817af6d3b9bd450c6245173355c87352446f7a670d955568e262f6969724a9'
    );
    expect(warn).toHaveBeenCalledWith(
      '[warn]',
      expect.stringContaining('跳过 6 个缺少必填字段的节点')
    );
    warn.mockRestore();
  });

  it('looksLikeClashYaml 识别多种顶层写法', () => {
    expect(looksLikeClashYaml('proxies: []')).toBe(true);
    expect(looksLikeClashYaml('Proxy: []')).toBe(true);
    expect(looksLikeClashYaml('payload: []')).toBe(true);
    expect(looksLikeClashYaml('proxy-providers: {}')).toBe(true);
    expect(looksLikeClashYaml('- name: node')).toBe(true);
  });

  it('parseClashYamlReport 返回保留节点和丢弃明细', () => {
    const report = parseClashYamlReport(`
proxies:
  - { name: bad, type: ss, server: 1.1.1.1, port: 443, cipher: auto }
  - { name: ok, type: ss, server: 1.1.1.2, port: 443, cipher: aes-128-gcm, password: p }
`);

    expect(report.total).toBe(2);
    expect(report.proxies.map((proxy) => proxy.name)).toEqual(['ok']);
    expect(report.invalid).toEqual([
      { name: 'bad', type: 'ss', errors: ['password', 'cipher(auto)'] },
    ]);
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
