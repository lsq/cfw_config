import { load } from 'js-yaml';
import type { ClashProxy } from '../types';
import { logger } from '../utils/logger';
// converter.ts 来自 lsq/cfw_config（运行 `pnpm vendor` 获取），本项目已修正 http-opts 兼容性。
import { linkToClash, tryDecodeBase64SubscriptionLinks } from '../utils/converter';
import { looksLikeClashYaml, parseClashYaml } from './yaml';

export interface ShareLinkParseResult {
  proxies: ClashProxy[];
  /** converter 报告无法识别的行数 */
  skipped: number;
}

/**
 * 分享链接（含整段 base64 订阅）→ Clash 节点。
 * linkToClash 的入参是字符串数组，所以这里按行拆分；整段 base64 由它内部拼接、解码。
 */
export function parseShareLinks(text: string): ShareLinkParseResult {
  // 兜底：内容其实是 Clash YAML
  if (looksLikeClashYaml(text)) return { proxies: parseClashYaml(text), skipped: 0 };

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return { proxies: [], skipped: 0 };

  // 先解码整段 base64 订阅，避免把 base64 行误算成“不支持的链接”。
  const decoded = tryDecodeBase64SubscriptionLinks(lines);
  const inputLines = decoded ?? lines;

  // converter 对不认识的协议逐行 console.error，量大时很吵：调用期间静音并计数
  let skipped = 0;
  const origError = console.error;
  const origWarn = console.warn;
  console.error = () => {
    skipped++;
  };
  console.warn = () => {};
  let result: { success: boolean; data: string };
  try {
    result = linkToClash(inputLines, 'proxies') as unknown as { success: boolean; data: string };
  } finally {
    console.error = origError;
    console.warn = origWarn;
  }

  if (!result.success) {
    logger.warn('[parse] linkToClash 未得到有效节点');
    return { proxies: [], skipped };
  }

  try {
    return { proxies: parseClashYaml(result.data), skipped };
  } catch (e) {
    logger.error(`[parse] linkToClash 输出无法解析为 YAML: ${(e as Error).message}`);
    return { proxies: [], skipped };
  }
}
