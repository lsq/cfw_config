import type { GroupBy } from '../config/schema';
import type { TaggedProxy } from '../dedupe';
import type { ClashProxy } from '../types';

/** 内置地区规则，按顺序匹配，先中先得。拉丁缩写要求前后不是字母，避免误伤。 */
export const BUILTIN_REGION_RULES: Record<string, string> = {
  HK: '香港|(?<![a-z])HK(?![a-z])|Hong ?Kong|🇭🇰',
  TW: '台湾|台灣|臺灣|(?<![a-z])TW(?![a-z])|Taiwan|🇹🇼',
  JP: '日本|东京|大阪|(?<![a-z])JP(?![a-z])|Japan|Tokyo|Osaka|🇯🇵',
  SG: '新加坡|狮城|(?<![a-z])SG(?![a-z])|Singapore|🇸🇬',
  US: '美国|美國|(?<![a-z])USA?(?![a-z])|United ?States|Los ?Angeles|San ?Jose|Seattle|🇺🇸',
  KR: '韩国|韓國|首尔|(?<![a-z])KR(?![a-z])|Korea|Seoul|🇰🇷',
  UK: '英国|英國|(?<![a-z])(?:UK|GB)(?![a-z])|United ?Kingdom|Britain|London|🇬🇧',
};

export const OTHER_GROUP = 'other';

export function compileRegionRules(custom?: Record<string, string>): [string, RegExp][] {
  const merged = { ...BUILTIN_REGION_RULES, ...(custom ?? {}) };
  return Object.entries(merged).map(([key, pattern]) => {
    try {
      return [key, new RegExp(pattern, 'iu')] as [string, RegExp];
    } catch (e) {
      throw new Error(`regionRules.${key} 不是合法正则: ${(e as Error).message}`);
    }
  });
}

export function regionOf(name: string, rules: [string, RegExp][]): string {
  for (const [key, re] of rules) if (re.test(name)) return key;
  return OTHER_GROUP;
}

/** 分组；Map 的 key 顺序为首次出现顺序，组内顺序保持输入顺序。 */
export function groupProxies(
  items: readonly TaggedProxy[],
  by: GroupBy,
  regionRules?: Record<string, string>,
): Map<string, ClashProxy[]> {
  const rules = by === 'region' ? compileRegionRules(regionRules) : [];
  const groups = new Map<string, ClashProxy[]>();
  for (const { proxy, provider } of items) {
    const key =
      by === 'provider'
        ? provider
        : by === 'type'
          ? String(proxy.type).toLowerCase()
          : regionOf(proxy.name, rules);
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push(proxy);
  }
  return groups;
}
