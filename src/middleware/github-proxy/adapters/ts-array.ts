import JSON5 from 'json5';
import { blobToRaw } from '../../../utils/github';
import { describeError, fetchText } from '../../../utils/fetch';
import type { TsArraySource } from '../../../config/schema';
import type { ProxyCandidate } from '../types';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeTemplateString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== '\\') {
      if (ch === '\r') {
        out += '\n';
        if (raw[i + 1] === '\n') i++;
      } else {
        out += ch;
      }
      continue;
    }

    const next = raw[++i];
    if (next === undefined) throw new Error('模板字符串以未完成的转义结尾');
    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case 'v':
        out += '\v';
        break;
      case '0':
        out += '\0';
        break;
      case '\r':
        if (raw[i + 1] === '\n') i++;
        break;
      case '\n':
        break;
      case 'x': {
        const hex = raw.slice(i + 1, i + 3);
        if (!/^[0-9a-f]{2}$/i.test(hex)) throw new Error('模板字符串包含非法的 \\x 转义');
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 2;
        break;
      }
      case 'u': {
        if (raw[i + 1] === '{') {
          const end = raw.indexOf('}', i + 2);
          if (end === -1) throw new Error('模板字符串包含未闭合的 \\u{...} 转义');
          const hex = raw.slice(i + 2, end);
          if (!/^[0-9a-f]+$/i.test(hex)) throw new Error('模板字符串包含非法的 \\u{...} 转义');
          const codePoint = Number.parseInt(hex, 16);
          if (codePoint > 0x10ffff) throw new Error('模板字符串包含超出范围的 \\u{...} 转义');
          out += String.fromCodePoint(codePoint);
          i = end;
        } else {
          const hex = raw.slice(i + 1, i + 5);
          if (!/^[0-9a-f]{4}$/i.test(hex)) throw new Error('模板字符串包含非法的 \\u 转义');
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        }
        break;
      }
      default:
        out += next;
    }
  }
  return out;
}

function normalizeTemplateLiterals(literal: string): string {
  let out = '';
  for (let i = 0; i < literal.length; i++) {
    const ch = literal[i]!;
    const next = literal[i + 1];

    if (ch === '/' && next === '/') {
      const end = literal.indexOf('\n', i);
      if (end === -1) {
        out += literal.slice(i);
        break;
      }
      out += literal.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = literal.indexOf('*/', i + 2);
      if (end === -1) throw new Error('数组字面量中的注释没有闭合');
      out += literal.slice(i, end + 2);
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let end = i + 1;
      for (; end < literal.length; end++) {
        if (literal[end] === '\\') end++;
        else if (literal[end] === ch) break;
      }
      if (end >= literal.length) throw new Error('数组字面量中的字符串没有闭合');
      out += literal.slice(i, end + 1);
      i = end;
      continue;
    }
    if (ch === '`') {
      let end = i + 1;
      let closed = false;
      for (; end < literal.length; end++) {
        const c = literal[end]!;
        if (c === '\\') {
          end++;
          continue;
        }
        if (c === '`') {
          closed = true;
          break;
        }
        if (c === '$' && literal[end + 1] === '{') {
          throw new Error('数组字面量包含带 ${} 插值的模板字符串，无法静态解析');
        }
      }
      if (!closed) throw new Error('数组字面量中的模板字符串没有闭合');
      out += JSON.stringify(decodeTemplateString(literal.slice(i + 1, end)));
      i = end;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * 从 TS 源码里截出 `export const NAME ... = [ ... ]` 的数组字面量文本。
 * 不执行任何代码：按字符扫描，识别字符串/模板串/注释，做方括号配对。
 */
export function extractExportedArray(source: string, exportName: string): string {
  const head = new RegExp(`export\\s+(?:const|let|var)\\s+${escapeRegExp(exportName)}\\b[^=]*=\\s*`);
  const m = head.exec(source);
  if (!m) throw new Error(`找不到 export ${exportName}`);

  const start = m.index + m[0].length;
  if (source[start] !== '[') throw new Error(`export ${exportName} 的值不是数组字面量`);

  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      for (i++; i < source.length; i++) {
        if (source[i] === '\\') i++;
        else if (source[i] === ch) break;
      }
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`export ${exportName} 的方括号没有闭合`);
}

export function parseTsArraySource(src: TsArraySource, text: string): ProxyCandidate[] {
  const literal = extractExportedArray(text, src.export);
  let normalized: string;
  try {
    normalized = normalizeTemplateLiterals(literal);
  } catch (e) {
    throw new Error(`${src.name}: ${(e as Error).message}`);
  }
  let arr: unknown;
  try {
    arr = JSON5.parse(normalized);
  } catch (e) {
    throw new Error(`${src.name}: 数组字面量无法解析（可能含变量或表达式）: ${(e as Error).message}`);
  }
  if (!Array.isArray(arr)) throw new Error(`${src.name}: 解析结果不是数组`);

  const out: ProxyCandidate[] = [];
  for (const item of arr) {
    const v =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object'
          ? (item as Record<string, unknown>)[src.urlField]
          : undefined;
    if (typeof v === 'string' && v.trim()) out.push({ url: v, source: src.name });
  }
  return out;
}

/**
 * 下载并解析。blob 链接先转 raw，先直连；失败后依次用 fallbackProxies 重试（前缀拼接）。
 */
export async function fetchTsArraySource(
  src: TsArraySource,
  opts: { fetchImpl?: typeof fetch; fallbackProxies?: string[]; timeout?: number } = {},
): Promise<ProxyCandidate[]> {
  const rawUrl = blobToRaw(src.api) ?? src.api;
  const attempts = [rawUrl, ...(opts.fallbackProxies ?? []).map((p) => `${p.replace(/\/+$/, '')}/${rawUrl}`)];
  const errors: string[] = [];

  for (const url of attempts) {
    try {
      const res = await fetchText(url, { timeout: opts.timeout ?? 15_000, fetchImpl: opts.fetchImpl });
      if (res.ok && res.text.includes(src.export)) return parseTsArraySource(src, res.text);
      errors.push(`${url} → HTTP ${res.status}${res.ok ? '（内容不含目标导出）' : ''}`);
    } catch (e) {
      errors.push(`${url} → ${describeError(e)}`);
    }
  }
  throw new Error(`${src.name}: 获取失败\n    ${errors.join('\n    ')}`);
}
