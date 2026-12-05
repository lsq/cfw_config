import net from 'node:net';
import { prepareProxyForClash } from '../../proxy-compat';
import type { ClashProxy } from '../../types';
import { pool } from '../../utils/pool';
import type { L0Accepted, L0Rejected, L0Result } from '../types';

const DEFAULT_SUPPORTED_TYPES = new Set([
  'ss',
  'ssr',
  'vmess',
  'vless',
  'trojan',
  'hysteria',
  'hysteria2',
  'tuic',
  'wireguard',
  'http',
  'socks5',
  'anytls',
]);

export interface L0Options {
  concurrency?: number;
  supportedTypes?: ReadonlySet<string>;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const value = ip.toLowerCase();
  if (value === '::' || value === '::1') return true;
  if (value.startsWith('fc') || value.startsWith('fd')) return true;
  if (
    value.startsWith('fe8') ||
    value.startsWith('fe9') ||
    value.startsWith('fea') ||
    value.startsWith('feb')
  ) {
    return true;
  }
  if (value.startsWith('ff')) return true;
  if (value.startsWith('2001:db8:')) return true;
  if (value.startsWith('::ffff:')) {
    return isBlockedIpv4(value.slice('::ffff:'.length));
  }
  return false;
}

export function isBlockedAddress(address: string): boolean {
  const version = net.isIP(address);
  if (version === 4) return isBlockedIpv4(address);
  if (version === 6) return isBlockedIpv6(address);
  return false;
}

function staticValidation(
  proxy: ClashProxy,
  supportedTypes: ReadonlySet<string>
): string | null {
  const type = String(proxy.type ?? '').toLowerCase();
  if (!supportedTypes.has(type)) return `不支持的 type: ${type || '(空)'}`;
  const server = String(proxy.server ?? '').trim();
  if (!server) return 'server 为空';
  const port = Number(proxy.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return `端口非法: ${String(proxy.port)}`;
  }
  const prepared = prepareProxyForClash({ ...proxy, type, server, port });
  if (prepared.errors.length > 0) {
    return `缺少必填字段: ${prepared.errors.join(', ')}`;
  }
  const chained = Boolean(
    (proxy as Record<string, unknown>)['dialer-proxy'] ??
      (proxy as Record<string, unknown>).dialerProxy
  );
  if (!chained && net.isIP(server) && isBlockedAddress(server)) {
    return `内网/保留地址: ${server}`;
  }
  return null;
}

export async function l0Filter(
  items: readonly { fp: string; proxy: ClashProxy }[],
  options: L0Options = {}
): Promise<L0Result> {
  const concurrency = options.concurrency ?? 100;
  const supportedTypes = options.supportedTypes ?? DEFAULT_SUPPORTED_TYPES;

  const accepted: L0Accepted[] = [];
  const rejected: L0Rejected[] = [];

  await pool(items, concurrency, async ({ fp, proxy }) => {
    const name = String(proxy.name ?? `${proxy.type}-${proxy.server}:${proxy.port}`);
    const staticError = staticValidation(proxy, supportedTypes);
    if (staticError) {
      rejected.push({ fp, name, reason: staticError });
      return;
    }

    // 域名不在 L0 解析；交给 mihomo 用测试专用 DNS 处理，避免本机 DNS 误杀。
    const prepared = prepareProxyForClash({
      ...proxy,
      type: String(proxy.type).toLowerCase(),
    });
    accepted.push({ fp, proxy: prepared.proxy });
  });

  return { accepted, rejected };
}
