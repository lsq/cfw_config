import { describe, expect, it } from 'vitest';
import { dedupeKey, dedupeProxies } from '../src/dedupe';
import type { ClashProxy } from '../src/types';

const vmess = (over: Record<string, unknown> = {}): ClashProxy => ({
  name: 'n',
  type: 'vmess',
  server: 'A.example.com',
  port: 443,
  uuid: 'AAAA-1',
  ...over,
});

describe('dedupeKey', () => {
  it('server 大小写不敏感；name 不参与', () => {
    expect(dedupeKey(vmess({ name: 'x' }))).toBe(dedupeKey(vmess({ name: 'y', server: 'a.example.com' })));
  });
  it('vmess/vless 取 uuid，trojan/ss/hysteria2 取 password', () => {
    expect(dedupeKey(vmess())).toContain('|aaaa-1');
    expect(dedupeKey({ name: 'n', type: 'trojan', server: 's', port: 1, password: 'Pw' })).toBe('trojan|s|1|Pw');
    expect(dedupeKey({ name: 'n', type: 'ss', server: 's', port: 1, password: 'p', cipher: 'aes' })).toBe('ss|s|1|p');
    expect(dedupeKey({ name: 'n', type: 'hysteria2', server: 's', port: 1, password: 'p' })).toBe('hysteria2|s|1|p');
  });
  it('tuic 取 uuid + password', () => {
    expect(dedupeKey({ name: 'n', type: 'tuic', server: 's', port: 1, uuid: 'U', password: 'p' })).toBe('tuic|s|1|u:p');
  });
  it('ws path 有则加入', () => {
    const a = dedupeKey(vmess({ network: 'ws', 'ws-opts': { path: '/a' } }));
    const b = dedupeKey(vmess({ network: 'ws', 'ws-opts': { path: '/b' } }));
    const none = dedupeKey(vmess());
    expect(a).not.toBe(b);
    expect(a.endsWith('|ws:/a')).toBe(true);
    expect(none).not.toContain('ws:');
  });
  it('port 数字与字符串等价', () => {
    expect(dedupeKey(vmess({ port: 443 }))).toBe(dedupeKey(vmess({ port: '443' })));
  });
});

describe('dedupeProxies', () => {
  it('跨 provider 重复只保留先出现者', () => {
    const { items, stats } = dedupeProxies([
      { provider: 'fanpx', proxies: [vmess({ name: 'one' })] },
      { provider: 'xrayvip', proxies: [vmess({ name: 'dup' }), vmess({ name: 'two', uuid: 'other' })] },
    ]);
    expect(items.map((i) => [i.provider, i.proxy.name])).toEqual([
      ['fanpx', 'one'],
      ['xrayvip', 'two'],
    ]);
    expect(stats).toEqual({ total: 3, unique: 2, duplicates: 1, renamed: 0 });
  });
  it('ws path 不同视为不同节点', () => {
    const { items } = dedupeProxies([
      {
        provider: 'p',
        proxies: [
          vmess({ name: 'a', 'ws-opts': { path: '/1' } }),
          vmess({ name: 'b', 'ws-opts': { path: '/2' } }),
        ],
      },
    ]);
    expect(items).toHaveLength(2);
  });
  it('同名不同 key 加 -2、-3 后缀，全局唯一', () => {
    const { items, stats } = dedupeProxies([
      { provider: 'p1', proxies: [vmess({ name: 'HK', uuid: '1' }), vmess({ name: 'HK', uuid: '2' })] },
      { provider: 'p2', proxies: [vmess({ name: 'HK', uuid: '3' })] },
    ]);
    expect(items.map((i) => i.proxy.name)).toEqual(['HK', 'HK-2', 'HK-3']);
    expect(stats.renamed).toBe(2);
  });
  it('不修改入参对象', () => {
    const p1 = vmess({ name: 'X', uuid: '1' });
    const p2 = vmess({ name: 'X', uuid: '2' });
    dedupeProxies([{ provider: 'p', proxies: [p1, p2] }]);
    expect(p2.name).toBe('X');
  });
});
