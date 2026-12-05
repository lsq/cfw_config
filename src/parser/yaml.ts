import { load } from 'js-yaml';
import type { ClashProxy } from '../types';
import {
  normalizeProxyForClash,
  prepareProxyForClash,
  proxyValidationErrors,
} from '../proxy-compat';
import { logger } from '../utils/logger';

export { normalizeProxyForClash, proxyValidationErrors };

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
    for (const provider of Object.values(
      providers as Record<string, unknown>
    )) {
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

export interface InvalidClashProxy {
  name: string;
  type: string;
  errors: string[];
}

export interface ClashYamlParseReport {
  /** 通过 isProxyLike 的原始节点数 */
  total: number;
  /** 清洗、校验后保留的节点 */
  proxies: ClashProxy[];
  /** 被丢弃的节点及原因 */
  invalid: InvalidClashProxy[];
}

/** 与 parseClashYaml 相同，但额外返回被丢弃节点的明细，供调试脚本使用。 */
export function parseClashYamlReport(text: string): ClashYamlParseReport {
  const doc = load(text, { json: true }) as unknown;
  const list = collectProxyList(doc).filter(isProxyLike);
  const proxies: ClashProxy[] = [];
  const invalid: InvalidClashProxy[] = [];
  for (const p of list) {
    const proxy = { ...p };
    proxy.name =
      proxy.name != null
        ? String(proxy.name)
        : `${proxy.type}-${proxy.server}:${proxy.port}`;
    proxy.server = String(proxy.server);
    proxy.port = Number(proxy.port);
    const prepared = prepareProxyForClash(proxy);
    if (prepared.errors.length > 0) {
      invalid.push({
        name: proxy.name,
        type: proxy.type,
        errors: prepared.errors,
      });
      continue;
    }
    proxies.push(prepared.proxy);
  }
  return { total: list.length, proxies, invalid };
}

/**
 * 解析 Clash YAML，取 `proxies`（兼容旧版 `Proxy`、proxy-provider 的 `payload`、根为数组）。
 * 用 json:true 让重复 key 后者覆盖，而不是整个文件解析失败——订阅文件里常见。
 */
export function parseClashYaml(text: string): ClashProxy[] {
  const report = parseClashYamlReport(text);
  if (report.invalid.length > 0) {
    const examples = report.invalid
      .slice(0, 3)
      .map((item) => `${item.name} (${item.type}: ${item.errors.join(', ')})`);
    logger.warn(
      `[parse] 跳过 ${report.invalid.length} 个缺少必填字段的节点: ` +
        examples.join('; ') +
        (report.invalid.length > 3 ? ' ...' : '')
    );
  }
  return report.proxies;
}
