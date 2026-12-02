import { load } from 'js-yaml';
import type { ClashProxy } from '../types';

function isProxyLike(v: unknown): v is ClashProxy {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.type === 'string' && o.server != null && o.port != null;
}

function collectProxyList(doc: unknown): unknown[] {
  if (Array.isArray(doc)) return doc;
  if (!doc || typeof doc !== 'object') return [];

  const o = doc as Record<string, unknown>;
  const list: unknown[] = [];
  const append = (value: unknown) => {
    if (Array.isArray(value)) list.push(...value);
  };

  append(o.proxies);
  append(o.Proxy);
  append(o.payload);

  const providers = o['proxy-providers'];
  if (providers && typeof providers === 'object' && !Array.isArray(providers)) {
    for (const provider of Object.values(providers as Record<string, unknown>)) {
      if (Array.isArray(provider)) {
        append(provider);
      } else if (provider && typeof provider === 'object') {
        const p = provider as Record<string, unknown>;
        append(p.proxies);
        append(p.payload);
      }
    }
  }

  return list;
}

/** 看起来像 Clash YAML（顶层有 proxies:） */
export function looksLikeClashYaml(text: string): boolean {
  return (
    /^\s*(?:proxies|Proxy|payload|proxy-providers)\s*:/m.test(text) ||
    /^\s*-\s+(?:name|type)\s*:/m.test(text)
  );
}

/**
 * 解析 Clash YAML，取 `proxies`（兼容旧版 `Proxy`、proxy-provider 的 `payload`、根为数组）。
 * 用 json:true 让重复 key 后者覆盖，而不是整个文件解析失败——订阅文件里常见。
 */
export function parseClashYaml(text: string): ClashProxy[] {
  const doc = load(text, { json: true }) as unknown;
  const list = collectProxyList(doc);
  if (list.length === 0) return [];
  return list.filter(isProxyLike).map((p) => {
    const proxy = { ...p };
    proxy.name = proxy.name != null ? String(proxy.name) : `${proxy.type}-${proxy.server}:${proxy.port}`;
    proxy.server = String(proxy.server);
    proxy.port = Number(proxy.port);
    return proxy;
  });
}
