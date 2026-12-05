import { load } from 'js-yaml';
import { describe, expect, it, vi } from 'vitest';
import { linkToClash } from '../src/utils/converter';

interface ClashDoc {
  proxies: Array<Record<string, unknown>>;
}

function convert(link: string): Record<string, unknown> {
  const result = linkToClash([link], 'proxies');
  expect(result.success).toBe(true);
  const doc = load(result.data) as ClashDoc;
  expect(doc.proxies).toHaveLength(1);
  return doc.proxies[0]!;
}

describe('converter http-opts', () => {
  it('vmess http 传输把 path / Host 输出为数组', () => {
    const vmess = Buffer.from(
      JSON.stringify({
        v: '2',
        ps: 'vmess-http',
        add: 'example.com',
        port: 443,
        id: '11111111-1111-1111-1111-111111111111',
        aid: 0,
        scy: 'auto',
        net: 'http',
        type: 'none',
        host: 'example.com',
        path: '/transport',
        tls: 'tls',
      }),
      'utf8'
    ).toString('base64');

    const node = convert(`vmess://${vmess}`);

    expect(node.network).toBe('http');
    expect(node['http-opts']).toEqual({
      path: ['/transport'],
      headers: { Host: ['example.com'] },
    });
  });

  it('vless http 传输规范化 path 和多个 header', () => {
    const host = encodeURIComponent(
      JSON.stringify({
        Host: 'example.com',
        'User-Agent': 'test-agent',
      })
    );
    const link =
      'vless://11111111-1111-1111-1111-111111111111@example.com:443' +
      `?type=http&security=tls&host=${host}` +
      `&path=${encodeURIComponent('/transport')}&sni=example.com#vless-http`;

    const node = convert(link);

    expect(node.network).toBe('http');
    expect(node['http-opts']).toEqual({
      path: ['/transport'],
      headers: {
        Host: ['example.com'],
        'User-Agent': ['test-agent'],
      },
    });
  });

  it('vless http 缺少 path 时回退到 /', () => {
    const link =
      'vless://11111111-1111-1111-1111-111111111111@example.com:443' +
      '?type=http&security=tls&host=example.com#vless-http';

    const node = convert(link);

    expect(node['http-opts']).toEqual({
      path: ['/'],
      headers: { Host: ['example.com'] },
    });
  });

  it('跳过缺少 cipher/password 的伪 ss 链接', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = linkToClash(
      ['ss://%40awlix_ir@213.163.207.91:443?type=tcp&encryption=none#broken'],
      'proxies'
    );

    expect(result.success).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('ss 2022 链接解码百分号编码的 key', () => {
    const result = linkToClash(
      [
        'ss://2022-blake3-aes-128-gcm:eCTZsyuW4wZz1MulSky%2Fiw%3D%3D@1.2.3.4:443#ss2022',
      ],
      'proxies'
    );
    expect(result.success).toBe(true);
    const doc = load(result.data) as ClashDoc;
    expect(doc.proxies[0]).toMatchObject({
      type: 'ss',
      cipher: '2022-blake3-aes-128-gcm',
      password: 'eCTZsyuW4wZz1MulSky/iw==',
    });
  });

  it('hysteria2 的浏览器指纹写入 client-fingerprint', () => {
    const node = convert(
      'hysteria2://pass@example.com:443?obfs=salamander&obfs-password=op&fp=chrome#hy2'
    );

    expect(node['client-fingerprint']).toBe('chrome');
    expect(node.fingerprint).toBeUndefined();
  });

  it('hysteria2 的 pinSHA256 保留为 fingerprint', () => {
    const pin =
      'df817af6d3b9bd450c6245173355c87352446f7a670d955568e262f6969724a9';
    const node = convert(
      `hysteria2://pass@example.com:443?pinSHA256=${pin}#hy2-pin`
    );

    expect(node.fingerprint).toBe(pin);
    expect(node['client-fingerprint']).toBeUndefined();
  });

  it('跳过缺少 obfs-password 的 hysteria2 节点', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = linkToClash(
      ['hysteria2://pass@example.com:443?obfs=salamander#bad-hy2'],
      'proxies'
    );

    expect(result.success).toBe(false);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('obfs-password')
    );
    error.mockRestore();
  });

  it('跳过 cipher 为 auto 的 ss 节点', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = linkToClash(
      ['ss://auto:pass@1.2.3.4:443#bad-ss'],
      'proxies'
    );

    expect(result.success).toBe(false);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('cipher(auto)')
    );
    error.mockRestore();
  });
});
