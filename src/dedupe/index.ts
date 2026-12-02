import type { ClashProxy } from '../types';
import { dedupeKey } from './key';

export { dedupeKey } from './key';

export interface TaggedProxy {
  proxy: ClashProxy;
  /** 首次出现该节点的 provider */
  provider: string;
}

export interface DedupeStats {
  total: number;
  unique: number;
  duplicates: number;
  /** 因重名被加了后缀的节点数 */
  renamed: number;
}

/**
 * 全局去重（保留首次出现者）+ 全局 name 唯一。
 * 输入顺序即优先级：先出现的 provider、再按其内部顺序。
 * 不修改入参对象。
 */
export function dedupeProxies(
  inputs: readonly { provider: string; proxies: readonly ClashProxy[] }[],
): { items: TaggedProxy[]; stats: DedupeStats } {
  const seenKeys = new Set<string>();
  const usedNames = new Set<string>();
  const items: TaggedProxy[] = [];
  let total = 0;
  let renamed = 0;

  for (const { provider, proxies } of inputs) {
    for (const original of proxies) {
      total++;
      const key = dedupeKey(original);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const proxy: ClashProxy = { ...original };
      const base = String(proxy.name ?? '').trim() || `${proxy.type}-${proxy.server}:${proxy.port}`;
      let name = base;
      for (let n = 2; usedNames.has(name); n++) name = `${base}-${n}`;
      if (name !== base) renamed++;
      usedNames.add(name);
      proxy.name = name;

      items.push({ proxy, provider });
    }
  }

  return { items, stats: { total, unique: items.length, duplicates: total - items.length, renamed } };
}
