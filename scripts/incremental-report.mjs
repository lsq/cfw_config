#!/usr/bin/env node

/**
 * 对 jiedian（或指定 source）的现有 nodp 产物执行真实增量测速，并生成可读报告。
 *
 * 默认读取 outputs/<source>/nodp，写入 outputs/<source>/incremental。
 * 默认只跑 100 个节点，避免误触全量；--all 才跑全量。
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);

const HELP = `用法: node scripts/incremental-report.mjs [options]

默认 source=jiedian，读取 outputs/jiedian/nodp，运行真实 L0-L2 并生成报告。

选项:
  --source <id>       来源，默认 jiedian
  --config <path>     config.yaml，默认 ./config.yaml
  --dir <path>        nodp 输入目录，默认 outputs/<source>/nodp
  --store-dir <path>  缓存目录，默认 outputs/<source>/incremental
  --out <path>        导出目录，默认 <store-dir>/available
  --limit <n>         去重后只测前 n 个节点，默认 100；0 表示全量
  --all               等价于 --limit 0
  --force             强制重测本轮节点
  --full              全量校准（忽略 nextTest）
  --sample-ratio <n>  覆盖未到期节点抽样比例（0~1）
  --mihomo <path>     指定 mihomo 可执行文件
  --top <n>           报告展示前 n 个可用节点，默认 20
  --report <path>     Markdown 报告路径，默认 <out>/incremental-report.md
  --report-only       不跑测速，只渲染已有结果
  --json              以 JSON 输出报告
  -h, --help          显示帮助
`;

function toAbs(value) {
  return path.resolve(repoRoot, value);
}

function parseArgs(argv) {
  const opts = {
    source: 'jiedian',
    config: 'config.yaml',
    limit: 100,
    top: 20,
    full: false,
    force: false,
    reportOnly: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (!next) throw new Error(`${arg} 缺少参数值`);
      return next;
    };
    switch (arg) {
      case '--source':
        opts.source = value();
        break;
      case '--config':
        opts.config = value();
        break;
      case '--dir':
        opts.dir = value();
        break;
      case '--store-dir':
        opts.storeDir = value();
        break;
      case '--out':
        opts.out = value();
        break;
      case '--limit': {
        const parsed = Number(value());
        if (!Number.isInteger(parsed) || parsed < 0) {
          throw new Error('--limit 必须是非负整数');
        }
        opts.limit = parsed === 0 ? undefined : parsed;
        break;
      }
      case '--all':
        opts.limit = undefined;
        break;
      case '--force':
        opts.force = true;
        break;
      case '--full':
        opts.full = true;
        break;
      case '--sample-ratio': {
        const parsed = Number(value());
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
          throw new Error('--sample-ratio 必须是 0~1 之间的数字');
        }
        opts.sampleRatio = parsed;
        break;
      }
      case '--mihomo':
        opts.mihomo = value();
        break;
      case '--top': {
        const parsed = Number(value());
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new Error('--top 必须是正整数');
        }
        opts.top = parsed;
        break;
      }
      case '--report':
        opts.report = value();
        break;
      case '--report-only':
        opts.reportOnly = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        throw new Error(`未知参数: ${arg}`);
    }
  }
  return opts;
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error(`无法读取 JSON ${file}: ${error.message}`);
  }
}

function formatTime(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '-';
  return new Date(seconds * 1000).toLocaleString('zh-CN', {
    hour12: false,
  });
}

function formatMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  return `${Math.round(value)} ms`;
}

function formatNumber(value, digits = 3) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  return value.toFixed(digits);
}

function formatPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  return `${(value * 100).toFixed(1)}%`;
}

const TIMING_STAGES = [
  ['prepare', 'prepare（读取/去重/调度）'],
  ['l0', 'L0 静态预筛'],
  ['l1', 'L1 TCP 预筛'],
  ['l2', 'L2 延迟测试（含复测）'],
  ['persistExport', 'persist/export'],
];

function timingRows(run) {
  const timings = run?.timingsMs;
  if (!timings) return [];
  return TIMING_STAGES.map(([key, label]) => ({
    key,
    label,
    ms: timings[key],
  }));
}

function slowestTiming(run) {
  const rows = timingRows(run).filter(
    (row) => typeof row.ms === 'number' && Number.isFinite(row.ms)
  );
  if (rows.length === 0) return null;
  return rows.reduce((slowest, row) =>
    row.ms > slowest.ms ? row : slowest
  );
}

function cell(value) {
  const text = String(value ?? '-');
  return text.replaceAll('|', '\\|');
}

function deriveReport(available, stateFile, topN) {
  const nodes = Array.isArray(available?.nodes) ? available.nodes : [];
  const topNodes = nodes.slice(0, topN).map((node, index) => ({
    rank: index + 1,
    name: node.proxy?.name ?? '-',
    type: node.proxy?.type ?? '-',
    server: node.proxy?.server ?? '-',
    port: node.proxy?.port ?? '-',
    delay: node.state?.delayEwma ?? null,
    score: node.score,
    latencyConfidence: node.latencyConfidence,
    failStreak: node.state?.failStreak ?? 0,
  }));

  const typeMap = new Map();
  for (const node of nodes) {
    const type = String(node.proxy?.type ?? 'unknown');
    const entry = typeMap.get(type) ?? {
      type,
      count: 0,
      delaySum: 0,
      delayCount: 0,
      scoreSum: 0,
    };
    entry.count += 1;
    if (typeof node.state?.delayEwma === 'number') {
      entry.delaySum += node.state.delayEwma;
      entry.delayCount += 1;
    }
    if (typeof node.score === 'number') entry.scoreSum += node.score;
    typeMap.set(type, entry);
  }
  const typeBreakdown = [...typeMap.values()]
    .map((entry) => ({
      type: entry.type,
      count: entry.count,
      averageDelay:
        entry.delayCount > 0 ? entry.delaySum / entry.delayCount : null,
      averageScore: entry.count > 0 ? entry.scoreSum / entry.count : null,
    }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));

  const states = stateFile?.states
    ? Object.values(stateFile.states)
    : [];
  const reasonMap = new Map();
  for (const state of states) {
    if (!state?.lastError) continue;
    const reason = String(state.lastError);
    reasonMap.set(reason, (reasonMap.get(reason) ?? 0) + 1);
  }
  const failureReasons = [...reasonMap.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
    .slice(0, 15);

  return {
    topNodes,
    typeBreakdown,
    failureReasons,
    stateNodes: states.length,
  };
}

function renderMarkdown({ opts, paths, run, exportSummary, available, derived }) {
  const lines = [];
  lines.push(`# ${opts.source} 增量实测报告`);
  lines.push('');
  lines.push(
    `- 生成时间：${formatTime(exportSummary?.generatedAt ?? run?.now)}`
  );
  lines.push(`- 模式：${opts.reportOnly ? '仅渲染已有结果' : '真实 L0-L2 测速'}`);
  lines.push(`- 配置：${paths.config}`);
  lines.push(`- 输入：${paths.inputDir}`);
  lines.push(`- 缓存：${paths.storeDir}`);
  lines.push(`- 导出：${paths.outputDir}`);
  lines.push(
    `- 限制：${
      opts.reportOnly
        ? '不适用（仅渲染）'
        : opts.limit === undefined
          ? '全量'
          : `${opts.limit} 个节点`
    }`
  );
  if (run) {
    lines.push(`- 耗时：${formatMs(run.elapsedMs)}`);
    lines.push(
      `- full：${run.full}${opts.reportOnly ? '' : `；force：${opts.force}`}`
    );
  }
  lines.push('');

  lines.push('## 阶段耗时');
  lines.push('');
  const timings = timingRows(run);
  const slowest = slowestTiming(run);
  if (timings.length === 0) {
    lines.push('> 本轮摘要没有 timingsMs（旧缓存报告或仅渲染模式）。');
  } else {
    lines.push('| 阶段 | 耗时 | 占比 |');
    lines.push('|---|---:|---:|');
    const total = run.timingsMs?.total ?? run.elapsedMs;
    for (const timing of timings) {
      const ratio =
        typeof total === 'number' && total > 0
          ? timing.ms / total
          : null;
      lines.push(
        `| ${timing.label} | ${formatMs(timing.ms)} | ${formatPercent(ratio)} |`
      );
    }
    lines.push(`| **total** | **${formatMs(total)}** | **100.0%** |`);
    lines.push('');
    if (slowest) {
      lines.push(
        `- 最慢阶段：**${slowest.label}**，${formatMs(slowest.ms)}`
      );
    }
  }
  lines.push('');

  lines.push('## 漏斗');
  lines.push('');
  if (run) {
    lines.push('| 阶段 | 输入 | 通过/可用 | 失败 | 跳过/过滤 |');
    lines.push('|---|---:|---:|---:|---:|');
    lines.push(
      `| L0 | ${run.l0.input} | ${run.l0.accepted} | ${run.l0.rejected} | - |`
    );
    lines.push(
      `| L1（${run.l1.mode ?? '-'}） | ${run.l1.input} | ${run.l1.passed} | ${run.l1.failed} | UDP ${run.l1.udpSkipped} |`
    );
    lines.push(
      `| L2 | ${run.l2.input} | ${run.l2.ok} | ${run.l2.failed} | ${run.l2.skipped}（${run.l2.engine}） |`
    );
    lines.push('');
    lines.push(
      `- 文件：${run.files}；解析：${run.parsed}；去重后：${run.deduped}（重复 ${run.duplicates}）`
    );
    lines.push(
      `- 到期：${run.due}；抽样：${run.sampled}；金丝雀：${run.canaries}；环境可信：${run.environmentOk}；漂移升级：${run.driftEscalated}`
    );
    lines.push(`- 清理 GONE：${run.goneDeleted}`);
  } else {
    lines.push('> 未找到本轮运行摘要；以下仅展示已有导出报告。');
  }
  lines.push('');

  lines.push('## 导出');
  lines.push('');
  lines.push(`- 可用节点：${exportSummary?.count ?? available?.count ?? 0}`);
  lines.push(
    `- 评分：${exportSummary?.scoreProfile ?? available?.scoreProfile ?? '-'} / v${exportSummary?.scoreVersion ?? available?.scoreVersion ?? '-'}`
  );
  lines.push(
    `- speedSource：measured ${exportSummary?.speedSource?.measured ?? 0}，missing ${exportSummary?.speedSource?.missing ?? 0}`
  );
  lines.push(
    `- latencyConfidence：平均 ${formatNumber(exportSummary?.latencyConfidence?.average)}，zero ${exportSummary?.latencyConfidence?.zero ?? 0}`
  );
  lines.push(
    `- state 节点数：${derived.stateNodes}；失败原因种类：${derived.failureReasons.length}`
  );
  lines.push('');

  lines.push(`## Top ${derived.topNodes.length} 可用节点`);
  lines.push('');
  if (derived.topNodes.length === 0) {
    lines.push('> 本轮没有可用节点。');
  } else {
    lines.push(
      '| # | 名称 | 类型 | 地址 | 延迟 | 分数 | 置信度 | 失败连击 |'
    );
    lines.push('|---:|---|---|---|---:|---:|---:|---:|');
    for (const node of derived.topNodes) {
      lines.push(
        `| ${node.rank} | ${cell(node.name)} | ${cell(node.type)} | ${cell(`${node.server}:${node.port}`)} | ${formatMs(node.delay)} | ${formatNumber(node.score)} | ${formatNumber(node.latencyConfidence)} | ${node.failStreak} |`
      );
    }
  }
  lines.push('');

  lines.push('## 类型分布');
  lines.push('');
  if (derived.typeBreakdown.length === 0) {
    lines.push('> 无数据。');
  } else {
    lines.push('| 类型 | 数量 | 平均延迟 | 平均分数 |');
    lines.push('|---|---:|---:|---:|');
    for (const item of derived.typeBreakdown) {
      lines.push(
        `| ${cell(item.type)} | ${item.count} | ${formatMs(item.averageDelay)} | ${formatNumber(item.averageScore)} |`
      );
    }
  }
  lines.push('');

  lines.push('## 失败原因 Top');
  lines.push('');
  if (derived.failureReasons.length === 0) {
    lines.push('> 缓存中没有 lastError 记录。');
  } else {
    lines.push('| 原因 | 数量 |');
    lines.push('|---|---:|');
    for (const item of derived.failureReasons) {
      lines.push(`| ${cell(item.reason)} | ${item.count} |`);
    }
  }
  lines.push('');

  lines.push('## 产物');
  lines.push('');
  lines.push(`- ${paths.availableYaml}`);
  lines.push(`- ${paths.availableJson}`);
  lines.push(`- ${paths.summaryJson}`);
  lines.push(`- ${paths.reportJson}`);
  lines.push(`- ${paths.reportMd}`);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  const config = toAbs(opts.config);
  const inputDir = opts.dir
    ? toAbs(opts.dir)
    : path.join(repoRoot, 'outputs', opts.source, 'nodp');
  const storeDir = opts.storeDir
    ? toAbs(opts.storeDir)
    : path.join(repoRoot, 'outputs', opts.source, 'incremental');
  const outputDir = opts.out
    ? toAbs(opts.out)
    : path.join(storeDir, 'available');
  const reportMd = opts.report
    ? toAbs(opts.report)
    : path.join(outputDir, 'incremental-report.md');
  const reportJson = reportMd.endsWith('.md')
    ? `${reportMd.slice(0, -3)}.json`
    : `${reportMd}.json`;
  const paths = {
    config,
    inputDir,
    storeDir,
    outputDir,
    availableYaml: path.join(outputDir, 'available.yaml'),
    availableJson: path.join(outputDir, 'available.json'),
    summaryJson: path.join(outputDir, 'summary.json'),
    stateJson: path.join(storeDir, 'state.json'),
    reportMd,
    reportJson,
  };

  if (!existsSync(paths.stateJson) && !opts.reportOnly) {
    // runIncremental 会自动创建；这里只给一个更明确的提示。
    await mkdir(storeDir, { recursive: true });
  }

  const previous = opts.reportOnly ? await readJson(reportJson) : null;
  let run = null;
  if (!opts.reportOnly) {
    const libFile = path.join(repoRoot, 'lib', 'incremental.mjs');
    if (!existsSync(libFile)) {
      throw new Error('缺少 lib/incremental.mjs，请先运行 pnpm build');
    }
    const { runIncremental } = await import(pathToFileURL(libFile).href);
    const deps = {};
    if (opts.mihomo) {
      const binary = toAbs(opts.mihomo);
      if (!existsSync(binary)) throw new Error(`mihomo 不存在: ${binary}`);
      deps.resolveMihomo = () => ({ binary });
    }
    run = await runIncremental({
      config,
      source: opts.source,
      inputDir,
      storeDir,
      outputDir,
      limit: opts.limit,
      full: opts.full,
      force: opts.force,
      sampleRatio: opts.sampleRatio,
      deps,
    });
  } else {
    run = previous?.run ?? null;
  }

  const exportSummary = await readJson(paths.summaryJson);
  const available = await readJson(paths.availableJson);
  if (!exportSummary || !available) {
    throw new Error(
      `缺少导出结果：${paths.availableJson} 或 ${paths.summaryJson}。先运行一次真实测试。`
    );
  }
  const stateFile = await readJson(paths.stateJson);
  const derived = deriveReport(available, stateFile, opts.top);
  const report = {
    generatedAt: new Date().toISOString(),
    source: opts.source,
    reportOnly: opts.reportOnly,
    paths,
    run,
    export: exportSummary,
    derived,
  };
  const markdown = renderMarkdown({
    opts,
    paths,
    run,
    exportSummary,
    available,
    derived,
  });

  await mkdir(path.dirname(reportMd), { recursive: true });
  await writeFile(reportJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(reportMd, markdown, 'utf8');

  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else console.log(markdown);
  console.log(`\n报告已写入:\n- ${reportMd}\n- ${reportJson}`);
}

main().catch((error) => {
  console.error(`[incremental-report] ${error.message}`);
  process.exitCode = 1;
});
