import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config, Provider, ProviderMode } from '../config/schema';
import { readNodpMeta } from '../dedupe/meta';
import { dedupeKey } from '../dedupe/key';
import { planDownloads, sanitizeFileName } from '../downloader/filename';
import { fingerprint } from '../incremental/fingerprint';
import { readNodpDir } from '../incremental/reader';
import { parseProviderText } from '../parser';
import { resolveProviderSource } from '../sources';
import type { ClashProxy } from '../types';

export type NodeTestStatus =
  'ok' | 'failed' | 'skipped' | 'bypassed' | 'untested';

export interface ProviderStat {
  name: string;
  mode: ProviderMode;
  /** 下载文件解析出的原始节点数；下载不完整时为已解析到的数量。 */
  raw: number;
  /** 同一 provider 内按去重 key 去重后的数量；下载不完整时为 null。 */
  sourceUnique: number | null;
  /** 全局去重后实际归到该 provider 的节点数（nodp 产物）。 */
  deduped: number;
  /** 该去重 key 只出现在这个 provider 的节点数；无法精确判断时为 null。 */
  onlyInProvider: number | null;
  /** 有 tested report 记录、且不是 skipTest bypass 的节点数。 */
  tested: number;
  passed: number;
  failed: number;
  skipped: number;
  bypassed: number;
  untested: number;
  /** 通过 / 已测。没有已测节点时为 null。 */
  passRate: number | null;
  /** 已测 / 去重后。没有去重后节点时为 null。 */
  coverage: number | null;
}

export interface ProviderStatsTotals {
  raw: number;
  sourceUnique: number | null;
  deduped: number;
  onlyInProvider: number | null;
  tested: number;
  passed: number;
  failed: number;
  skipped: number;
  bypassed: number;
  untested: number;
  passRate: number | null;
  coverage: number | null;
}

export interface NodeDetail {
  name: string;
  type: string;
  server: string;
  port: number;
  status: NodeTestStatus;
  /** 本轮 report 的延迟；没有时回退到 state.delayEwma。 */
  latencyMs: number | null;
  /** state.okCnt / state.testCnt，范围 0~1。 */
  stability: number | null;
  testCount: number;
  okCount: number;
  failStreak: number;
  lastError?: string;
}

export interface ProviderDetail {
  provider: string;
  total: number;
  shown: number;
  truncated: boolean;
  nodes: NodeDetail[];
}

export interface SourceStatsReport {
  version: 1;
  generatedAt: string;
  source: string;
  configFile: string | null;
  paths: {
    downloadDir: string;
    nodpDir: string;
    testedDir: string;
  };
  rawComplete: boolean;
  totals: ProviderStatsTotals;
  providers: ProviderStat[];
  detail?: ProviderDetail;
  warnings: string[];
}

export interface CollectSourceStatsOptions {
  config: Config;
  source?: string;
  /** 指定后输出该 provider 的节点明细。 */
  provider?: string;
  /** 明细最多输出多少个；0 表示全部，默认 100。 */
  detailLimit?: number;
  configFile?: string;
  now?: Date;
}

interface NodeRecord {
  fp: string;
  proxy: ClashProxy;
}

interface TestedRowState {
  testCnt?: number;
  okCnt?: number;
  failStreak?: number;
  delayEwma?: number | null;
  lastError?: string;
}

interface TestedRow {
  fp?: string;
  name?: string;
  type?: string;
  provider?: string | null;
  mode?: string;
  ok?: boolean;
  latency?: number;
  skipped?: boolean;
  bypassed?: boolean;
  state?: TestedRowState;
}

interface TestedIndex {
  byFp: Map<string, TestedRow>;
  byName: Map<string, TestedRow>;
  reports: number;
}

interface RawReadResult {
  byProvider: Map<string, ClashProxy[]>;
  complete: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function exitCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** 读取所有下载文件并解析节点；某个文件失败只记录 warning，不中断。 */
async function readRawProviders(
  downloadDir: string,
  providers: readonly Provider[],
  warnings: string[]
): Promise<RawReadResult> {
  const byProvider = new Map<string, ClashProxy[]>(
    providers.map((provider) => [provider.name, []])
  );
  const complete = new Set(providers.map((provider) => provider.name));

  for (const item of planDownloads(providers)) {
    const file = path.join(downloadDir, item.fileName);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      complete.delete(item.provider);
      warnings.push(
        `缺少下载文件 ${file}（provider=${item.provider}）：${
          exitCode(error) ?? (error as Error).message
        }`
      );
      continue;
    }

    try {
      const parsed = parseProviderText(item.type, text);
      byProvider.get(item.provider)?.push(...parsed.proxies);
      if (parsed.skipped > 0) {
        warnings.push(`${file}: 跳过 ${parsed.skipped} 行不支持的分享链接`);
      }
    } catch (error) {
      complete.delete(item.provider);
      warnings.push(
        `解析下载文件失败 ${file}（provider=${item.provider}）：${
          (error as Error).message
        }`
      );
    }
  }

  return { byProvider, complete };
}

/** 读取 nodp 及其 meta，按 provider 归档去重后的节点。 */
async function readNodpProviders(
  nodpDir: string,
  providers: readonly Provider[],
  warnings: string[]
): Promise<Map<string, NodeRecord[]>> {
  const byProvider = new Map<string, NodeRecord[]>(
    providers.map((provider) => [provider.name, []])
  );
  const providerByFileKey = new Map(
    providers.map((provider) => [
      sanitizeFileName(provider.name),
      provider.name,
    ])
  );
  const read = await readNodpDir(nodpDir);
  if (read.files === 0) {
    warnings.push(`没有找到 *_nodp.yaml：${nodpDir}（先运行 dedupe？）`);
    return byProvider;
  }

  let meta: Awaited<ReturnType<typeof readNodpMeta>> = {};
  try {
    meta = await readNodpMeta(nodpDir);
  } catch (error) {
    warnings.push((error as Error).message);
  }

  const seen = new Set<string>();
  for (const entry of read.entries) {
    for (const proxy of entry.proxies) {
      const provider =
        meta[entry.key]?.[proxy.name] ??
        providerByFileKey.get(entry.key) ??
        entry.key;
      let list = byProvider.get(provider);
      if (!list) {
        list = [];
        byProvider.set(provider, list);
      }
      const fp = fingerprint(proxy);
      const dedupe = `${provider}\u0000${fp}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      list.push({ fp, proxy });
    }
  }

  return byProvider;
}

/** 读取 tested 快照中的全部 report，按 fingerprint 建索引。 */
async function readTestedIndex(
  testedDir: string,
  warnings: string[]
): Promise<TestedIndex> {
  const byFp = new Map<string, TestedRow>();
  const byName = new Map<string, TestedRow>();
  let names: string[];
  try {
    names = (await readdir(testedDir))
      .filter((name) => name.endsWith('_tested.report.json'))
      .sort();
  } catch (error) {
    if (exitCode(error) !== 'ENOENT') {
      warnings.push(
        `无法读取 tested 目录 ${testedDir}: ${(error as Error).message}`
      );
    }
    return { byFp, byName, reports: 0 };
  }

  for (const name of names) {
    const file = path.join(testedDir, name);
    let data: unknown;
    try {
      data = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      warnings.push(
        `无法读取 tested report ${file}: ${(error as Error).message}`
      );
      continue;
    }
    const results =
      isRecord(data) && Array.isArray(data.results) ? data.results : [];
    for (const item of results) {
      if (!isRecord(item)) continue;
      const row = item as TestedRow;
      if (typeof row.name !== 'string') continue;
      const fp = typeof row.fp === 'string' ? row.fp : undefined;
      if (fp) {
        const previous = byFp.get(fp);
        if (!previous || (row.ok === true && previous.ok !== true)) {
          byFp.set(fp, row);
        }
      }
      byName.set(row.name, row);
    }
  }

  if (names.length === 0) {
    warnings.push(
      `没有找到 *_tested.report.json：${testedDir}（先运行 test？）`
    );
  }
  return { byFp, byName, reports: names.length };
}

function rowForNode(
  node: NodeRecord,
  tested: TestedIndex
): TestedRow | undefined {
  return tested.byFp.get(node.fp) ?? tested.byName.get(node.proxy.name);
}

function statusForRow(row: TestedRow | undefined): NodeTestStatus {
  if (!row) return 'untested';
  if (row.bypassed === true || row.mode === 'skipTest') return 'bypassed';
  if (row.skipped === true) return 'skipped';
  return row.ok === true ? 'ok' : 'failed';
}

function stateNumbers(row: TestedRow | undefined): {
  testCount: number;
  okCount: number;
  failStreak: number;
  stability: number | null;
} {
  const state = row?.state;
  const testCount = finiteNumber(state?.testCnt) ?? 0;
  const okCount = finiteNumber(state?.okCnt) ?? 0;
  const failStreak = finiteNumber(state?.failStreak) ?? 0;
  return {
    testCount,
    okCount,
    failStreak,
    stability: testCount > 0 ? okCount / testCount : null,
  };
}

function latencyForRow(row: TestedRow | undefined): number | null {
  return finiteNumber(row?.latency) ?? finiteNumber(row?.state?.delayEwma);
}

function countProvider(
  provider: Pick<Provider, 'name' | 'mode'>,
  rawByProvider: ReadonlyMap<string, readonly ClashProxy[]>,
  rawComplete: ReadonlySet<string>,
  nodpByProvider: ReadonlyMap<string, readonly NodeRecord[]>,
  tested: TestedIndex,
  uniqueKeys: ReadonlySet<string> | null
): ProviderStat {
  const rawProxies = rawByProvider.get(provider.name) ?? [];
  const ownKeys = new Set(rawProxies.map((proxy) => dedupeKey(proxy)));
  const complete = rawComplete.has(provider.name);
  const records = nodpByProvider.get(provider.name) ?? [];

  let testedCount = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let bypassed = 0;
  let untested = 0;
  for (const record of records) {
    switch (statusForRow(rowForNode(record, tested))) {
      case 'ok':
        testedCount += 1;
        passed += 1;
        break;
      case 'failed':
        testedCount += 1;
        failed += 1;
        break;
      case 'skipped':
        testedCount += 1;
        skipped += 1;
        break;
      case 'bypassed':
        bypassed += 1;
        break;
      case 'untested':
        untested += 1;
        break;
    }
  }

  const onlyInProvider = uniqueKeys
    ? [...ownKeys].filter((key) => uniqueKeys.has(key)).length
    : null;
  return {
    name: provider.name,
    mode: provider.mode,
    raw: rawProxies.length,
    sourceUnique: complete ? ownKeys.size : null,
    deduped: records.length,
    onlyInProvider,
    tested: testedCount,
    passed,
    failed,
    skipped,
    bypassed,
    untested,
    passRate: testedCount > 0 ? passed / testedCount : null,
    coverage: records.length > 0 ? testedCount / records.length : null,
  };
}

function sumNullable(
  values: readonly (number | null)[],
  exact: boolean
): number | null {
  return exact
    ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    : null;
}

function totalsOf(
  providers: readonly ProviderStat[],
  rawComplete: boolean
): ProviderStatsTotals {
  let raw = 0;
  let deduped = 0;
  let tested = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let bypassed = 0;
  let untested = 0;
  for (const provider of providers) {
    raw += provider.raw;
    deduped += provider.deduped;
    tested += provider.tested;
    passed += provider.passed;
    failed += provider.failed;
    skipped += provider.skipped;
    bypassed += provider.bypassed;
    untested += provider.untested;
  }

  return {
    raw,
    sourceUnique: sumNullable(
      providers.map((provider) => provider.sourceUnique),
      rawComplete
    ),
    deduped,
    onlyInProvider: sumNullable(
      providers.map((provider) => provider.onlyInProvider),
      rawComplete
    ),
    tested,
    passed,
    failed,
    skipped,
    bypassed,
    untested,
    passRate: tested > 0 ? passed / tested : null,
    coverage: deduped > 0 ? tested / deduped : null,
  };
}

function buildDetail(
  provider: string,
  records: readonly NodeRecord[],
  tested: TestedIndex,
  limit: number
): ProviderDetail {
  const statusOrder: Record<NodeTestStatus, number> = {
    ok: 0,
    bypassed: 1,
    failed: 2,
    skipped: 3,
    untested: 4,
  };
  const nodes = records
    .map((record): NodeDetail => {
      const row = rowForNode(record, tested);
      const status = statusForRow(row);
      const numbers = stateNumbers(row);
      return {
        name: String(record.proxy.name ?? ''),
        type: String(record.proxy.type ?? ''),
        server: String(record.proxy.server ?? ''),
        port: Number(record.proxy.port ?? 0),
        status,
        latencyMs: latencyForRow(row),
        stability: numbers.stability,
        testCount: numbers.testCount,
        okCount: numbers.okCount,
        failStreak: numbers.failStreak,
        ...(row?.state?.lastError
          ? { lastError: String(row.state.lastError) }
          : {}),
      };
    })
    .sort((a, b) => {
      const byStatus = statusOrder[a.status] - statusOrder[b.status];
      if (byStatus !== 0) return byStatus;
      const aLatency = a.latencyMs ?? Number.POSITIVE_INFINITY;
      const bLatency = b.latencyMs ?? Number.POSITIVE_INFINITY;
      if (aLatency !== bLatency) return aLatency - bLatency;
      return a.name.localeCompare(b.name);
    });

  const shown = limit > 0 ? nodes.slice(0, limit) : nodes;
  return {
    provider,
    total: nodes.length,
    shown: shown.length,
    truncated: shown.length < nodes.length,
    nodes: shown,
  };
}

export async function collectSourceStats(
  options: CollectSourceStatsOptions
): Promise<SourceStatsReport> {
  const resolved = await resolveProviderSource(options.config, options.source);
  const providers = resolved.providers;
  const warnings: string[] = [];
  const nodpDir = path.join(resolved.config.outputDir, 'nodp');
  const testedDir = path.join(resolved.config.outputDir, 'tested');

  const raw = await readRawProviders(
    resolved.config.downloadDir,
    providers,
    warnings
  );
  const nodp = await readNodpProviders(nodpDir, providers, warnings);
  const tested = await readTestedIndex(testedDir, warnings);

  const providersByKey = new Map<string, Set<string>>();
  for (const [provider, proxies] of raw.byProvider) {
    for (const proxy of proxies) {
      const key = dedupeKey(proxy);
      const owners = providersByKey.get(key) ?? new Set<string>();
      owners.add(provider);
      providersByKey.set(key, owners);
    }
  }
  const onlyKeys = new Set(
    [...providersByKey]
      .filter(([, owners]) => owners.size === 1)
      .map(([key]) => key)
  );
  const rawComplete = providers.every((provider) =>
    raw.complete.has(provider.name)
  );
  const uniqueKeys = rawComplete ? onlyKeys : null;

  const providerStats = providers.map((provider) =>
    countProvider(
      provider,
      raw.byProvider,
      raw.complete,
      nodp,
      tested,
      uniqueKeys
    )
  );
  const report: SourceStatsReport = {
    version: 1,
    generatedAt: (options.now ?? new Date()).toISOString(),
    source: resolved.id,
    configFile: options.configFile ?? null,
    paths: {
      downloadDir: resolved.config.downloadDir,
      nodpDir,
      testedDir,
    },
    rawComplete,
    totals: totalsOf(providerStats, rawComplete),
    providers: providerStats,
    warnings,
  };

  if (options.provider) {
    const selected = providerStats.find(
      (provider) => provider.name === options.provider
    );
    if (!selected) {
      throw new Error(
        `provider 不存在: ${options.provider}；可选: ${providers
          .map((provider) => provider.name)
          .join(', ')}`
      );
    }
    report.detail = buildDetail(
      selected.name,
      nodp.get(selected.name) ?? [],
      tested,
      options.detailLimit ?? 100
    );
  }

  return report;
}

function formatInteger(value: number | null): string {
  return value === null ? '-' : String(value);
}

function formatPercent(value: number | null): string {
  return value === null ? '-' : `${(value * 100).toFixed(1)}%`;
}

function formatLatency(value: number | null): string {
  return value === null ? '-' : `${Math.round(value)} ms`;
}

function formatStability(node: NodeDetail): string {
  if (node.stability === null) return '-';
  return `${(node.stability * 100).toFixed(1)}% (${node.okCount}/${node.testCount})`;
}

function cell(value: unknown): string {
  return String(value ?? '-').replaceAll('|', '\\|');
}

const STATUS_LABELS: Record<NodeTestStatus, string> = {
  ok: '通过',
  failed: '失败',
  skipped: '跳过',
  bypassed: 'bypass',
  untested: '未测',
};

export function renderSourceStatsMarkdown(report: SourceStatsReport): string {
  const lines: string[] = [];
  lines.push(`# ${report.source} 节点源统计`);
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt}`);
  if (report.configFile) lines.push(`- 配置：${report.configFile}`);
  lines.push(`- 下载目录：${report.paths.downloadDir}`);
  lines.push(`- nodp 目录：${report.paths.nodpDir}`);
  lines.push(`- tested 目录：${report.paths.testedDir}`);
  lines.push(
    `- 下载解析：${report.rawComplete ? '完整' : '不完整（缺少或解析失败的文件见 warnings）'}`
  );
  lines.push('');
  lines.push('## 统计口径');
  lines.push('');
  lines.push('- 解析：下载文件解析出的原始节点数，未去重。');
  lines.push('- 源内去重：同一 provider 内按去重 key 去重后的节点数。');
  lines.push(
    '- 去重后：全局去重后实际归到该 provider 的节点数（来自 nodp 产物）。'
  );
  lines.push(
    '- 独有：该去重 key 只出现在这一个 provider；下载不完整时显示 `-`。'
  );
  lines.push('- 已测：tested report 中有记录的节点，不含 skipTest bypass。');
  lines.push('- 通过率 = 通过 / 已测；覆盖 = 已测 / 去重后。');
  lines.push('');

  lines.push('## Provider 统计');
  lines.push('');
  lines.push(
    '| Provider | Mode | 解析 | 源内去重 | 去重后 | 独有 | 已测 | 通过 | 通过率 | 覆盖 |'
  );
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const provider of report.providers) {
    lines.push(
      `| ${cell(provider.name)} | ${provider.mode} | ${provider.raw} | ${formatInteger(provider.sourceUnique)} | ${provider.deduped} | ${formatInteger(provider.onlyInProvider)} | ${provider.tested} | ${provider.passed} | ${formatPercent(provider.passRate)} | ${formatPercent(provider.coverage)} |`
    );
  }
  const totals = report.totals;
  lines.push(
    `| **合计** | | ${totals.raw} | ${formatInteger(totals.sourceUnique)} | ${totals.deduped} | ${formatInteger(totals.onlyInProvider)} | ${totals.tested} | ${totals.passed} | ${formatPercent(totals.passRate)} | ${formatPercent(totals.coverage)} |`
  );
  lines.push('');

  if (report.detail) {
    const detail = report.detail;
    lines.push(
      `## ${detail.provider} 节点明细（${detail.shown}/${detail.total}）`
    );
    lines.push('');
    if (detail.nodes.length === 0) {
      lines.push('> 该 provider 在 nodp 中没有节点。');
    } else {
      lines.push(
        '| # | 节点名称 | 协议 | 延迟 | 稳定性 | 状态 | 连败 | 最近错误 |'
      );
      lines.push('|---:|---|---|---:|---|---|---:|---|');
      detail.nodes.forEach((node, index) => {
        lines.push(
          `| ${index + 1} | ${cell(node.name)} | ${cell(node.type)} | ${formatLatency(node.latencyMs)} | ${formatStability(node)} | ${STATUS_LABELS[node.status]} | ${node.failStreak} | ${cell(node.lastError ?? '')} |`
        );
      });
      lines.push('');
      if (detail.truncated) {
        lines.push(
          `> 仅显示前 ${detail.shown} 个节点；使用 --all 查看全部 ${detail.total} 个。`
        );
      }
    }
    lines.push('');
  }

  if (report.warnings.length > 0) {
    lines.push('## Warnings');
    lines.push('');
    for (const warning of report.warnings) {
      lines.push(`- ${warning}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}
