import type { ClashProxy } from '../types';

function s(v: unknown): string {
  return v == null ? '' : String(v);
}

/** 认证字段：随协议不同。 */
function authPart(p: ClashProxy): string {
  switch (String(p.type).toLowerCase()) {
    case 'vmess':
    case 'vless':
      return s(p.uuid).toLowerCase();
    case 'trojan':
    case 'ss':
    case 'ssr':
    case 'hysteria2':
    case 'anytls':
      return s(p.password);
    case 'tuic':
      return `${s(p.uuid).toLowerCase()}:${s(p.password)}`;
    case 'hysteria':
      return s(p['auth-str'] ?? p.auth ?? p['auth_str']);
    case 'wireguard':
      return s(p['public-key']);
    case 'http':
    case 'socks5':
      return `${s(p.username)}:${s(p.password)}`;
    default:
      return s(p.uuid ?? p.password);
  }
}

function wsPath(p: ClashProxy): string {
  const opts = p['ws-opts'];
  if (opts && typeof opts === 'object') {
    const path = (opts as Record<string, unknown>).path;
    if (path != null && path !== '') return String(path);
  }
  return '';
}

/** type | server(小写) | port | (password 或 uuid) | ws-path(有则加入) */
export function dedupeKey(p: ClashProxy): string {
  const parts = [s(p.type).toLowerCase(), s(p.server).toLowerCase(), s(p.port), authPart(p)];
  const ws = wsPath(p);
  if (ws) parts.push(`ws:${ws}`);
  return parts.join('|');
}
