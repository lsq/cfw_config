import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { listFiles } from '../output';
import { parseClashYamlReport } from '../parser/yaml';
import type { ClashProxy } from '../types';
import { logger } from '../utils/logger';
import { fingerprint } from './fingerprint';

export interface FingerprintedProxy {
  fp: string;
  proxy: ClashProxy;
}

export interface ReadNodpFile {
  /** 文件名去掉 `_nodp.yaml` 后缀后的 key */
  key: string;
  file: string;
  proxies: ClashProxy[];
}

export interface ReadNodpResult {
  files: number;
  total: number;
  invalid: number;
  proxies: ClashProxy[];
  entries: ReadNodpFile[];
}

/** 读取目录下所有 `*_nodp.yaml`。解析失败的单个文件只记录 warning，不中断整轮。 */
export async function readNodpDir(
  dir: string,
  options: { suffix?: string } = {}
): Promise<ReadNodpResult> {
  const suffix = options.suffix ?? '_nodp.yaml';
  const names = await listFiles(dir, suffix);
  const proxies: ClashProxy[] = [];
  const entries: ReadNodpFile[] = [];
  let total = 0;
  let invalid = 0;

  for (const name of names) {
    const file = path.join(dir, name);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    try {
      const report = parseClashYamlReport(text);
      total += report.total;
      invalid += report.invalid.length;
      proxies.push(...report.proxies);
      entries.push({
        key: name.slice(0, -suffix.length),
        file,
        proxies: report.proxies,
      });
    } catch {
      logger.warn(`[incremental] 跳过无法解析的 nodp 文件: ${file}`);
    }
  }

  return { files: names.length, total, invalid, proxies, entries };
}

/** 按增量指纹去重，保留首次出现的节点。 */
export function dedupeByFingerprint(proxies: readonly ClashProxy[]): {
  items: FingerprintedProxy[];
  duplicates: number;
} {
  const seen = new Set<string>();
  const items: FingerprintedProxy[] = [];
  let duplicates = 0;
  for (const proxy of proxies) {
    const fp = fingerprint(proxy);
    if (seen.has(fp)) {
      duplicates++;
      continue;
    }
    seen.add(fp);
    items.push({ fp, proxy });
  }
  return { items, duplicates };
}
