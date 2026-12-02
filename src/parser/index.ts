import type { ProviderType } from '../types';
import { looksLikeClashYaml, parseClashYaml } from './yaml';
import { parseShareLinks, type ShareLinkParseResult } from './share-links';

export { parseClashYaml } from './yaml';
export { parseShareLinks } from './share-links';

/** 按 provider.type 分发；类型和实际内容不符时互相兜底。 */
export function parseProviderText(type: ProviderType, text: string): ShareLinkParseResult {
  if (type === 'yaml') {
    try {
      const proxies = parseClashYaml(text);
      if (proxies.length > 0 || looksLikeClashYaml(text)) return { proxies, skipped: 0 };
    } catch {
      // 不是合法 YAML，继续按分享链接尝试
    }
    return parseShareLinks(text); // 声明是 yaml，实际是分享链接/base64
  }
  return parseShareLinks(text); // 内部已处理「其实是 Clash YAML」
}
