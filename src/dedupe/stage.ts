import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config/schema';
import { planDownloads, sanitizeFileName } from '../downloader/filename';
import { groupProxies } from '../grouper';
import { cleanFiles, writeProxyFile } from '../output';
import { parseProviderText } from '../parser';
import type { ClashProxy } from '../types';
import { logger } from '../utils/logger';
import { dedupeProxies, type DedupeStats } from './index';
import { writeNodpMeta, type NodpMeta } from './meta';

export interface DedupeSummary extends DedupeStats {
  groupBy: Config['group']['by'];
  unusedProviders: number;
  skipTestNodes: number;
  /** 写出的文件：组名 → { 路径, 节点数 } */
  files: { key: string; path: string; count: number }[];
}

/**
 * Stage 2：读 download 目录里的文件 → 解析 → 全局去重 → 分组 → output/nodp/{key}_nodp.yaml
 * 文件位置由 planDownloads 重新计算得到（和 Stage 1 一致），不靠文件名前缀匹配。
 */
export async function dedupeProviders(config: Config): Promise<DedupeSummary> {
  const plan = planDownloads(config.providers);
  const activeProviders = config.providers.filter(
    (provider) => provider.mode !== 'unused'
  );

  const inputs: { provider: string; proxies: ClashProxy[] }[] =
    activeProviders.map((p) => ({
      provider: p.name,
      proxies: [],
    }));
  const byName = new Map(inputs.map((i) => [i.provider, i]));

  for (const item of plan) {
    if (!byName.has(item.provider)) continue;
    const file = path.join(config.downloadDir, item.fileName);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      logger.warn(`[dedupe] 找不到 ${file}，跳过（先运行 download？）`);
      continue;
    }
    try {
      const { proxies, skipped } = parseProviderText(item.type, text);
      logger.info(
        `[dedupe] ${item.fileName}: ${proxies.length} 个节点` + (skipped ? `，跳过 ${skipped} 行不支持的链接` : ''),
      );
      byName.get(item.provider)!.proxies.push(...proxies);
    } catch (e) {
      logger.warn(`[dedupe] 解析 ${item.fileName} 失败: ${(e as Error).message}`);
    }
  }

  const { items, stats } = dedupeProxies(inputs);
  const groups = groupProxies(items, config.group.by, config.group.regionRules);
  const modeByProvider = new Map(
    config.providers.map((provider) => [provider.name, provider.mode])
  );
  const skipTestNodes = items.filter(
    (item) => modeByProvider.get(item.provider) === 'skipTest'
  ).length;
  const providerByNode = new Map(
    items.map((item) => [item.proxy.name, item.provider])
  );

  const dir = path.join(config.outputDir, 'nodp');
  await cleanFiles(dir, ['_nodp.yaml']);
  const files: DedupeSummary['files'] = [];
  const meta: NodpMeta = {};
  for (const [key, proxies] of groups) {
    const fileKey = sanitizeFileName(key);
    const file = path.join(dir, `${fileKey}_nodp.yaml`);
    await writeProxyFile(file, proxies);
    files.push({ key, path: file, count: proxies.length });

    const providers: Record<string, string> = {};
    for (const proxy of proxies) {
      const provider = providerByNode.get(proxy.name);
      if (provider) providers[proxy.name] = provider;
    }
    meta[fileKey] = providers;
  }
  await writeNodpMeta(dir, meta);

  const unusedProviders = config.providers.length - activeProviders.length;
  logger.info(
    `[dedupe] 共 ${stats.total} 个，去重后 ${stats.unique} 个（重复 ${stats.duplicates}，重名改名 ${stats.renamed}），` +
      `按 ${config.group.by} 分成 ${files.length} 组；unused provider ${unusedProviders} 个，` +
      `skipTest 节点 ${skipTestNodes} 个`
  );
  return {
    ...stats,
    groupBy: config.group.by,
    unusedProviders,
    skipTestNodes,
    files,
  };
}
