#!/usr/bin/env node

/**
 * 对比 L2 的 group delay 与逐节点 /proxies/{name}/delay。
 *
 * 默认从 jiedian 的 mahdibland-v2rayaggregator_nodp.yaml 抽取 200 个分层样本，
 * 依次跑：
 * - 逐节点 concurrency=200（基准）
 * - 逐节点 concurrency=50
 * - 当前 group 配置（batchSize/instances 来自 config.yaml）
 * - group 对齐配置（batchSize=200, instances=1）
 *
 * 结果写到 debug-output/l2-compare/<timestamp>/，不会修改真实测速 state。
 */

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);

const DEFAULT_FILE = 'mahdibland-v2rayaggregator';
const DEFAULT_SOURCE = 'jiedian';
const DEFAULT_SAMPLE = 200;
const DEFAULT_SEED = 20261205;

const HELP = `用法: node scripts/compare-l2-group-vs-single.mjs [options]

对比 group delay 与逐节点 delay，默认 200 个分层样本。

选项:
  --source <id>       来源，默认 jiedian
  --file <key>        nodp 文件 key，默认 ${DEFAULT_FILE}
  --dir <path>        直接指定 nodp 目录
  --config <path>     config.yaml，默认 ./config.yaml
  --sample <n>        样本数，默认 ${DEFAULT_SAMPLE}
  --seed <n>          分层抽样随机种子，默认 ${DEFAULT_SEED}
  --mihomo <path>     指定 mihomo 可执行文件
  --out <dir>         输出目录，默认 debug-output/l2-compare/<timestamp>
  --json              控制台输出 JSON
  -h, --help          显示帮助
`;

function toAbs(value) {
  return path.resolve(repoRoot, value);
}

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      source: { type: 'string', default: DEFAULT_SOURCE },
      file: { type: 'string', default: DEFAULT_FILE },
      dir: { type: 'string' },
      config: { type: 'string', default: 'config.yaml' },
      sample: { type: 'string', default: String(DEFAULT_SAMPLE) },
      seed: { type: 'string', default: String(DEFAULT_SEED) },
      mihomo: { type: 'string' },
      out: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  });

  const sample = Number(values.sample);
  if (!Number.isInteger(sample) || sample <= 0) {
    throw new Error('--sample 必须是正整数');
  }
  const seed = Number(values.seed);
  if (!Number.isInteger(seed)) {
    throw new Error('--seed 必须是整数');
  }

  return {
    source: values.source,
    file: values.file.replace(/\.yaml$/i, '').replace(/_nodp$/i, ''),
    dir: values.dir ? toAbs(values.dir) : undefined,
    config: toAbs(values.config),
    sample,
    seed,
    mihomo: values.mihomo ? toAbs(values.mihomo) : undefined,
    out: values.out ? toAbs(values.out) : undefined,
    json: values.json,
    help: values.help === true,
  };
}

/** 固定种子的 PRNG，保证同一批样本可复现。 */
function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * 按节点 type 比例抽样。返回的节点保持输入对象，不修改原数组。
 * 采用最大余数法分配额度，类型名作为稳定的排序 tie-breaker。
 */
export function stratifiedSample(proxies, total, seed = DEFAULT_SEED) {
  if (total >= proxies.length) return [...proxies];
  const groups = new Map();
  for (const proxy of proxies) {
    const type = String(proxy.type ?? 'unknown').toLowerCase();
    const list = groups.get(type) ?? [];
    list.push(proxy);
    groups.set(type, list);
  }

  const types = [...groups.keys()].sort();
  const exact = types.map((type) => {
    const list = groups.get(type);
    return {
      type,
      list,
      value: (list.length / proxies.length) * total,
    };
  });
  const quotas = new Map(
    exact.map((item) => [item.type, Math.floor(item.value)])
  );
  let remaining = total - [...quotas.values()].reduce((sum, n) => sum + n, 0);
  const byRemainder = [...exact].sort(
    (a, b) =>
      b.value - Math.floor(b.value) - (a.value - Math.floor(a.value)) ||
      a.type.localeCompare(b.type)
  );
  for (const item of byRemainder) {
    if (remaining <= 0) break;
    const current = quotas.get(item.type) ?? 0;
    if (current >= item.list.length) continue;
    quotas.set(item.type, current + 1);
    remaining--;
  }

  const random = mulberry32(seed);
  const result = [];
  for (const item of exact) {
    const quota = quotas.get(item.type) ?? 0;
    result.push(...shuffle(item.list, random).slice(0, quota));
  }
  return result.sort((a, b) =>
    String(a.name ?? '').localeCompare(String(b.name ?? ''))
  );
}

function latencyStats(outcomes) {
  const values = outcomes
    .filter((item) => item.ok && typeof item.latency === 'number')
    .map((item) => item.latency)
    .sort((a, b) => a - b);
  if (values.length === 0) {
    return { count: 0, median: null, p95: null, average: null };
  }
  const at = (ratio) =>
    values[Math.min(values.length - 1, Math.ceil((values.length - 1) * ratio))];
  return {
    count: values.length,
    median: at(0.5),
    p95: at(0.95),
    average: values.reduce((sum, value) => sum + value, 0) / values.length,
  };
}

export function summarizeOutcomes(outcomes) {
  return {
    total: outcomes.length,
    ok: outcomes.filter((item) => item.ok).length,
    failed: outcomes.filter((item) => !item.ok).length,
    skipped: outcomes.filter((item) => item.skipped).length,
    latency: latencyStats(outcomes),
  };
}

function byFp(outcomes) {
  return new Map(outcomes.map((item) => [item.fp, item]));
}

/**
 * 以 reference（逐节点 200）为基准，统计另一组 arm 的一致性和误判。
 */
export function compareOutcomes(reference, arm) {
  const ref = byFp(reference);
  const other = byFp(arm);
  const examples = [];
  let bothOk = 0;
  let bothFail = 0;
  let refOnlyOk = 0;
  let armOnlyOk = 0;
  let missing = 0;

  for (const [fp, refItem] of ref) {
    const item = other.get(fp);
    if (!item) {
      missing++;
      continue;
    }
    if (refItem.ok && item.ok) bothOk++;
    else if (!refItem.ok && !item.ok) bothFail++;
    else if (refItem.ok && !item.ok) {
      refOnlyOk++;
      if (examples.length < 20) {
        examples.push({
          fp,
          type: refItem.type ?? null,
          name: refItem.name ?? null,
          referenceLatency: refItem.latency ?? null,
          armError: item.error ?? null,
        });
      }
    } else {
      armOnlyOk++;
    }
  }

  const comparable = reference.length - missing;
  return {
    bothOk,
    bothFail,
    refOnlyOk,
    armOnlyOk,
    missing,
    comparable,
    falseNegativeRate: comparable > 0 ? refOnlyOk / comparable : null,
    examples,
  };
}

function formatNumber(value, digits = 1) {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toFixed(digits)
    : '-';
}

function formatPercent(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${(value * 100).toFixed(2)}%`
    : '-';
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# L2 group delay vs 逐节点对比');
  lines.push('');
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 来源：${report.source}`);
  lines.push(`- nodp：${report.nodpFile}`);
  lines.push(`- 样本：${report.sample.total}（seed=${report.seed}）`);
  lines.push(`- mihomo：${report.mihomoPath}`);
  lines.push('');
  lines.push('## 样本分布');
  lines.push('');
  lines.push('| 类型 | 数量 |');
  lines.push('|---|---:|');
  for (const [type, count] of Object.entries(report.sample.byType)) {
    lines.push(`| ${type} | ${count} |`);
  }
  lines.push('');
  lines.push('## Arm 结果');
  lines.push('');
  lines.push('| Arm | 配置 | 成功 | 失败 | 耗时 | 延迟中位数 | P95 |');
  lines.push('|---|---|---:|---:|---:|---:|---:|');
  for (const arm of report.arms) {
    lines.push(
      `| ${arm.name} | ${arm.description} | ${arm.summary.ok} | ${arm.summary.failed} | ${Math.round(arm.elapsedMs)} ms | ${formatNumber(arm.summary.latency.median)} ms | ${formatNumber(arm.summary.latency.p95)} ms |`
    );
  }
  lines.push('');
  lines.push('## 与 single-200 对比');
  lines.push('');
  lines.push(
    '| Arm | 都成功 | 都失败 | 仅基准成功（group 漏判） | 仅该 Arm 成功（需复核） | group 漏判率 |'
  );
  lines.push('|---|---:|---:|---:|---:|---:|');
  for (const item of report.comparisons) {
    lines.push(
      `| ${item.arm} | ${item.bothOk} | ${item.bothFail} | ${item.refOnlyOk} | ${item.armOnlyOk} | ${formatPercent(item.falseNegativeRate)} |`
    );
  }
  lines.push('');
  const withExamples = report.comparisons.find(
    (item) => item.examples.length > 0
  );
  if (withExamples) {
    lines.push(`## 假阴性示例（${withExamples.arm}）`);
    lines.push('');
    lines.push('| 名称 | 类型 | 基准延迟 | Arm 错误 |');
    lines.push('|---|---|---:|---|');
    for (const item of withExamples.examples) {
      lines.push(
        `| ${String(item.name ?? '-').replaceAll('|', '\\|')} | ${item.type ?? '-'} | ${formatNumber(item.referenceLatency)} ms | ${String(item.armError ?? '-').replaceAll('|', '\\|')} |`
      );
    }
    lines.push('');
  }
  lines.push('## 产物');
  lines.push('');
  lines.push(`- ${report.outDir}/compare.json`);
  lines.push(`- ${report.outDir}/compare.md`);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

async function loadMihomoPath(values, config) {
  if (values.mihomo) {
    if (!existsSync(values.mihomo)) {
      throw new Error(`mihomo 不存在: ${values.mihomo}`);
    }
    return values.mihomo;
  }
  if (config.test.mihomoPath && existsSync(config.test.mihomoPath)) {
    return config.test.mihomoPath;
  }
  const fallback = path.join(repoRoot, 'downloads', 'mihomo.exe');
  if (existsSync(fallback)) return fallback;
  throw new Error('找不到 mihomo，请用 --mihomo 指定');
}

async function main() {
  const opts = parseOptions(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  const libIndexFile = path.join(repoRoot, 'lib', 'index.mjs');
  const libIncrementalFile = path.join(repoRoot, 'lib', 'incremental.mjs');
  if (!existsSync(libIndexFile) || !existsSync(libIncrementalFile)) {
    throw new Error(
      '缺少 lib/index.mjs 或 lib/incremental.mjs，请先运行 pnpm build'
    );
  }
  const lib = await import(pathToFileURL(libIndexFile).href);
  const incremental = await import(pathToFileURL(libIncrementalFile).href);
  const config = await lib.loadConfig(opts.config);

  const nodpDir = opts.dir ?? path.join(config.outputDir, opts.source, 'nodp');
  const read = await incremental.readNodpDir(nodpDir);
  const entry = read.entries.find((item) => item.key === opts.file);
  if (!entry) {
    throw new Error(
      `在 ${nodpDir} 找不到 ${opts.file}_nodp.yaml；可用: ${read.entries
        .map((item) => item.key)
        .join(', ')}`
    );
  }

  const sampleProxies = stratifiedSample(
    entry.proxies,
    Math.min(opts.sample, entry.proxies.length),
    opts.seed
  );
  const items = sampleProxies.map((proxy) => ({
    fp: incremental.fingerprint(proxy),
    proxy,
  }));
  const byType = {};
  for (const proxy of sampleProxies) {
    const type = String(proxy.type ?? 'unknown');
    byType[type] = (byType[type] ?? 0) + 1;
  }

  const mihomoPath = await loadMihomoPath(opts, config);
  const dns = config.incremental.l2.dns
    ? Object.fromEntries(
        Object.entries(config.incremental.l2.dns).filter(
          ([, value]) => value !== undefined
        )
      )
    : undefined;
  const base = {
    mihomoPath,
    url: config.incremental.l2.url,
    timeoutMs: config.incremental.l2.timeoutMs,
    groupDelayTimeoutMs: config.incremental.l2.groupDelayTimeoutMs,
    groupDelayFallback: config.incremental.l2.groupDelayFallback,
    unifiedDelay: config.incremental.l2.unifiedDelay,
    logLevel: config.incremental.l2.logLevel,
    ...(dns ? { dns } : {}),
  };
  const arms = [
    {
      name: 'single-200',
      description: '逐节点 concurrency=200',
      groupDelay: false,
      concurrency: 200,
      instances: 1,
      batchSize: items.length,
    },
    {
      name: 'single-50',
      description: '逐节点 concurrency=50',
      groupDelay: false,
      concurrency: 50,
      instances: 1,
      batchSize: items.length,
    },
    {
      name: 'group-current',
      description: `group batchSize=${config.incremental.l2.batchSize}, instances=${config.incremental.l2.instances}`,
      groupDelay: true,
      concurrency: 200,
      instances: config.incremental.l2.instances,
      batchSize: config.incremental.l2.batchSize,
    },
    {
      name: 'group-aligned-200x1',
      description: 'group batchSize=200, instances=1',
      groupDelay: true,
      concurrency: 200,
      instances: 1,
      batchSize: 200,
    },
    {
      name: 'group-legacy-800x2',
      description: 'group batchSize=800, instances=2（不按 concurrency 截断）',
      groupDelay: true,
      groupBatchCap: false,
      concurrency: 200,
      instances: config.incremental.l2.instances,
      batchSize: config.incremental.l2.batchSize,
    },
  ];

  const stamp = new Date()
    .toISOString()
    .replaceAll(':', '')
    .replace(/\.\d+Z$/, 'Z');
  const outDir =
    opts.out ?? path.join(repoRoot, 'debug-output', 'l2-compare', stamp);
  const report = {
    generatedAt: new Date().toISOString(),
    source: opts.source,
    nodpDir,
    nodpFile: entry.file,
    sample: {
      total: sampleProxies.length,
      byType,
    },
    seed: opts.seed,
    mihomoPath,
    config: {
      url: base.url,
      timeoutMs: base.timeoutMs,
      unifiedDelay: base.unifiedDelay,
      dns: dns ?? null,
      groupDelay: config.incremental.l2.groupDelay,
      groupDelayTimeoutMs: config.incremental.l2.groupDelayTimeoutMs,
      groupDelayFallback: config.incremental.l2.groupDelayFallback,
      batchSize: config.incremental.l2.batchSize,
      instances: config.incremental.l2.instances,
    },
    sampleNodes: sampleProxies.map((proxy, index) => ({
      fp: items[index].fp,
      name: proxy.name,
      type: proxy.type,
      server: proxy.server,
      port: proxy.port,
    })),
    arms: [],
    comparisons: [],
    outDir,
  };

  let reference;
  for (const arm of arms) {
    const started = performance.now();
    const outcomes = await incremental.l2Test(items, {
      ...base,
      ...arm,
      signal: undefined,
    });
    const elapsedMs = Math.round(performance.now() - started);
    const sampleByFp = new Map(
      items.map((item, index) => [item.fp, sampleProxies[index]])
    );
    const enriched = outcomes.map((item) => ({
      ...item,
      type: sampleByFp.get(item.fp)?.type,
      name: sampleByFp.get(item.fp)?.name,
    }));
    report.arms.push({
      name: arm.name,
      description: arm.description,
      options: arm,
      elapsedMs,
      summary: summarizeOutcomes(enriched),
      outcomes: enriched,
    });
    if (arm.name === 'single-200') reference = enriched;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  if (!reference) throw new Error('缺少 single-200 基准结果');
  report.comparisons = report.arms
    .filter((arm) => arm.name !== 'single-200')
    .map((arm) => ({
      arm: arm.name,
      ...compareOutcomes(reference, arm.outcomes),
    }));

  await mkdir(outDir, { recursive: true });
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  const markdown = renderMarkdown(report);
  await writeFile(path.join(outDir, 'compare.json'), jsonText, 'utf8');
  await writeFile(path.join(outDir, 'compare.md'), markdown, 'utf8');

  process.stdout.write(opts.json ? jsonText : markdown);
  console.error(`[compare-l2] 已写入 ${outDir}`);
}

const directRun =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (directRun) {
  main().catch((error) => {
    console.error(`[compare-l2] ${error.message}`);
    process.exitCode = 1;
  });
}
