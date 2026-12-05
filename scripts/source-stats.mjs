#!/usr/bin/env node

/**
 * 统计一个 source 下每个 provider 的节点数量、独有节点和测速通过率。
 *
 * 数据来源：
 * - downloads/：解析原始节点，计算源内去重和「只有这个源有」。
 * - outputs/<source>/nodp/：全局去重后实际归到每个 provider 的节点。
 * - outputs/<source>/tested/：通过、失败、延迟和稳定性。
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

const HELP = `用法: node scripts/source-stats.mjs [options] [provider]

统计一个 source 下每个 provider 的节点数和通过率；指定 provider 时输出节点明细。

选项:
  --source <id>       来源，默认 custom
  --provider <name>   输出该 provider 的节点明细（也可作为位置参数）
  --detail <name>     --provider 的别名
  --config <path>     config.yaml，默认 ./config.yaml
  --limit <n>         明细最多显示 n 个节点，默认 100；0 表示全部
  --all               等价于 --limit 0
  --json              输出 JSON
  --out <path>        同时写入文件；.json 后缀按 JSON 写，其他按 Markdown 写
  -h, --help          显示帮助

示例:
  pnpm stats:sources --source jiedian
  pnpm stats:sources --source jiedian --provider aiboboxx-v2rayfree
  pnpm stats:sources --source jiedian aiboboxx-v2rayfree --all
  pnpm stats:sources --source jiedian --json --out debug-output/jiedian-stats.json
`;

function toAbs(value) {
  return path.resolve(repoRoot, value);
}

function parseOptions(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      source: { type: 'string', default: 'custom' },
      provider: { type: 'string' },
      detail: { type: 'string' },
      config: { type: 'string', default: 'config.yaml' },
      limit: { type: 'string', default: '100' },
      all: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (positionals.length > 1) {
    throw new Error(
      `最多只能指定一个 provider，收到: ${positionals.join(' ')}`
    );
  }

  const limit = Number(values.limit);
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error('--limit 必须是非负整数');
  }

  const provider = values.provider ?? values.detail ?? positionals[0];
  if (values.provider && values.detail && values.provider !== values.detail) {
    throw new Error('--provider 与 --detail 不能同时指定不同的值');
  }
  if (provider && positionals[0] && provider !== positionals[0]) {
    throw new Error('位置参数与 --provider/--detail 不能同时指定不同的值');
  }

  return {
    source: values.source,
    provider,
    config: toAbs(values.config),
    detailLimit: values.all ? 0 : limit,
    json: values.json,
    out: values.out ? toAbs(values.out) : undefined,
    help: values.help === true,
  };
}

async function main() {
  const opts = parseOptions(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  const libFile = path.join(repoRoot, 'lib', 'index.mjs');
  if (!existsSync(libFile)) {
    throw new Error('缺少 lib/index.mjs，请先运行 pnpm build');
  }
  const lib = await import(pathToFileURL(libFile).href);
  const config = await lib.loadConfig(opts.config);
  const report = await lib.collectSourceStats({
    config,
    configFile: opts.config,
    source: opts.source,
    provider: opts.provider,
    detailLimit: opts.detailLimit,
  });

  const asJson =
    opts.json || opts.out?.toLowerCase().endsWith('.json') === true;
  const text = asJson
    ? `${JSON.stringify(report, null, 2)}\n`
    : lib.renderSourceStatsMarkdown(report);

  if (opts.out) {
    await mkdir(path.dirname(opts.out), { recursive: true });
    await writeFile(opts.out, text, 'utf8');
  }
  process.stdout.write(text);
  if (opts.out) {
    console.error(`[source-stats] 已写入 ${opts.out}`);
  }
}

main().catch((error) => {
  console.error(`[source-stats] ${error.message}`);
  process.exitCode = 1;
});
