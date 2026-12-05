#!/usr/bin/env node

/**
 * 检查 outputs/<source>/nodp/*_nodp.yaml 是否合法。
 *
 * 1. 用项目真实的 parseClashYamlReport() 解析并统计被过滤节点；
 * 2. 把保留节点写入临时 mihomo 配置，执行 `mihomo -t`；
 * 3. 若 mihomo 仍报非法节点，按 `proxy N:` 逐个剔除并记录原因；
 * 4. 输出 JSON 报告，默认写到 outputs/<source>/nodp-check.report.json。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dump, load } from 'js-yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function help() {
  console.log(`用法: node scripts/check-nodp.mjs [options]

选项:
  --source <id>     来源目录，读取 outputs/<id>/nodp，默认 custom
  --dir <path>      直接指定 nodp 目录（覆盖 --source）
  --mihomo <path>   指定 mihomo 可执行文件，默认 downloads/mihomo.exe 或 PATH 中的 mihomo
  --out <path>      报告输出路径，默认 outputs/<source>/nodp-check.report.json
  --limit <n>       mihomo 最多剔除多少个非法节点，默认 200
  --no-mihomo       只做解析检查，不启动 mihomo
  --verbose         打印全部非法节点明细
  -h, --help        显示帮助
`);
}

function parseArgs(argv) {
  const opts = {
    source: 'custom',
    limit: 200,
    checkMihomo: true,
    verbose: false,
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
      case '--dir':
        opts.dir = value();
        break;
      case '--mihomo':
        opts.mihomo = value();
        break;
      case '--out':
        opts.out = value();
        break;
      case '--limit':
        opts.limit = Number(value());
        if (!Number.isInteger(opts.limit) || opts.limit < 0) {
          throw new Error('--limit 必须是非负整数');
        }
        break;
      case '--no-mihomo':
        opts.checkMihomo = false;
        break;
      case '--verbose':
        opts.verbose = true;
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

async function loadParser() {
  const entry = path.join(repoRoot, 'lib', 'index.mjs');
  if (!existsSync(entry)) {
    throw new Error('lib/index.mjs 不存在，请先运行 pnpm build');
  }
  const mod = await import(pathToFileURL(entry).href);
  if (typeof mod.parseClashYamlReport !== 'function') {
    throw new Error('lib/index.mjs 未导出 parseClashYamlReport，请重新运行 pnpm build');
  }
  return mod.parseClashYamlReport;
}

function resolveMihomo(opts) {
  if (opts.mihomo) return path.resolve(repoRoot, opts.mihomo);
  const candidates =
    process.platform === 'win32'
      ? ['downloads/mihomo.exe', 'downloads/mihomo']
      : ['downloads/mihomo', 'downloads/mihomo.exe'];
  for (const candidate of candidates) {
    const full = path.join(repoRoot, candidate);
    if (existsSync(full)) return full;
  }
  return 'mihomo';
}

function isMihomoRunnable(bin) {
  const result = spawnSync(bin, ['-v'], { encoding: 'utf8', timeout: 5000 });
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) {
    return {
      ok: false,
      error: (result.stderr || result.stdout || `mihomo -v 退出码 ${result.status}`).trim(),
    };
  }
  return { ok: true, version: (result.stdout || '').trim() };
}

function extractMihomoError(output) {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const errorLine =
    lines.find((line) => /level=error/.test(line)) ??
    lines.find((line) => /test failed/.test(line)) ??
    lines.at(-1) ??
    '';
  const message = /msg="([^"]*)"/.exec(errorLine)?.[1];
  return message || errorLine;
}

/**
 * 为 *_nodp.yaml 建立 name -> 节点块索引。
 * 本项目写出的 nodp 固定为 `  - name: ...` 一项一个节点，
 * 因此用行首匹配即可取得 1-based 行号和原始节点内容。
 */
function indexProxyBlocks(text) {
  const lines = text.split(/\r?\n/);
  const starts = [];
  const nameLine = /^(\s*)-\s+name:\s*(.*)$/;
  let expectedIndent;
  for (let i = 0; i < lines.length; i++) {
    const match = nameLine.exec(lines[i]);
    if (!match) continue;
    const indent = match[1].length;
    if (expectedIndent === undefined) expectedIndent = indent;
    if (indent !== expectedIndent) continue;
    const rawName = match[2].trim();
    let name = rawName;
    try {
      name = String(load(`name: ${rawName}`)?.name ?? rawName);
    } catch {
      name = rawName.replace(/^['"]|['"]$/g, '');
    }
    starts.push({
      name,
      indent,
      startIndex: i,
      line: i + 1,
    });
  }

  const byName = new Map();
  for (let i = 0; i < starts.length; i++) {
    const current = starts[i];
    let endIndex = lines.length;
    for (let j = i + 1; j < starts.length; j++) {
      if (starts[j].indent <= current.indent) {
        endIndex = starts[j].startIndex;
        break;
      }
    }
    const block = {
      line: current.line,
      content: lines.slice(current.startIndex, endIndex).join('\n'),
    };
    const list = byName.get(current.name) ?? [];
    list.push(block);
    byName.set(current.name, list);
  }
  return byName;
}

function takeProxyBlock(index, name) {
  const list = index.get(name);
  return list && list.length > 0 ? list.shift() : null;
}

async function checkWithMihomo(entries, bin, limit) {
  const dir = await mkdtemp(path.join(tmpdir(), 'nodp-check-'));
  const configFile = path.join(dir, 'config.yaml');
  const removed = [];
  const current = entries.slice();
  let lastOutput = '';

  try {
    for (let attempt = 0; ; attempt++) {
      const config = {
        'external-controller': '127.0.0.1:19099',
        secret: 'nodp-check',
        'allow-lan': false,
        mode: 'rule',
        'log-level': 'error',
        ipv6: true,
        proxies: current.map((entry, index) => ({
          ...entry.proxy,
          name: `p${index}`,
        })),
        rules: ['MATCH,DIRECT'],
      };
      await writeFile(
        configFile,
        dump(config, { noRefs: true, lineWidth: -1 }),
        'utf8'
      );

      const result = spawnSync(bin, ['-t', '-f', configFile], {
        encoding: 'utf8',
        timeout: 120_000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      lastOutput = output;

      if (result.error) {
        return {
          status: 'failed',
          checked: current.length,
          removed,
          error: result.error.message,
        };
      }
      if (result.status === 0) {
        return {
          status: 'ok',
          checked: current.length,
          removed,
        };
      }

      const match = /proxy (\d+):/.exec(output);
      if (!match) {
        return {
          status: 'failed',
          checked: current.length,
          removed,
          error: extractMihomoError(output) || output.trim().slice(-4000),
        };
      }
      if (attempt >= limit) {
        return {
          status: 'failed',
          checked: current.length,
          removed,
          error: `已剔除 ${limit} 个节点后仍失败，停止重试`,
        };
      }

      const index = Number(match[1]);
      const entry = current[index];
      if (!entry) {
        return {
          status: 'failed',
          checked: current.length,
          removed,
          error: `mihomo 报错下标 ${index} 超出范围（共 ${current.length} 个节点）`,
        };
      }
      removed.push({
        index,
        reason: extractMihomoError(output),
        file: entry.file,
        line: entry.line,
        content: entry.content,
        proxy: entry.proxy,
      });
      current.splice(index, 1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  return {
    status: 'failed',
    checked: current.length,
    removed,
    error: extractMihomoError(lastOutput) || '未知错误',
  };
}

function printList(title, items, verbose) {
  if (items.length === 0) return;
  const limit = verbose ? items.length : Math.min(items.length, 10);
  console.log(`\n${title}（${items.length}${items.length > limit ? '，仅显示前 ' + limit + ' 条' : ''}）:`);
  for (const item of items.slice(0, limit)) {
    console.log(item);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    help();
    return 0;
  }

  const parseClashYamlReport = await loadParser();
  const nodpDir = opts.dir
    ? path.resolve(repoRoot, opts.dir)
    : path.join(repoRoot, 'outputs', opts.source, 'nodp');
  if (!existsSync(nodpDir)) {
    console.error(`[nodp-check] 目录不存在: ${nodpDir}`);
    return 1;
  }

  const files = (await readdir(nodpDir))
    .filter((file) => file.endsWith('_nodp.yaml'))
    .sort();
  if (files.length === 0) {
    console.error(`[nodp-check] 没有找到 *_nodp.yaml: ${nodpDir}`);
    return 1;
  }

  const fileReports = [];
  const entries = [];
  let total = 0;
  let invalidCount = 0;
  const invalidDetails = [];

  for (const file of files) {
    const full = path.join(nodpDir, file);
    try {
      const text = await readFile(full, 'utf8');
      const report = parseClashYamlReport(text);
      const blocks = indexProxyBlocks(text);
      total += report.total;
      invalidCount += report.invalid.length;
      for (const item of report.invalid) {
        const block = takeProxyBlock(blocks, item.name);
        invalidDetails.push({
          file,
          line: block?.line ?? null,
          content: block?.content ?? null,
          ...item,
        });
      }
      for (const proxy of report.proxies) {
        const block = takeProxyBlock(blocks, String(proxy.name));
        entries.push({
          proxy,
          file,
          line: block?.line ?? null,
          content: block?.content ?? null,
        });
      }
      fileReports.push({
        file,
        total: report.total,
        kept: report.proxies.length,
        invalid: report.invalid.length,
      });
    } catch (error) {
      fileReports.push({ file, error: error.message });
      console.error(`[nodp-check] 解析失败 ${file}: ${error.message}`);
    }
  }

  console.log(`[nodp-check] 目录: ${nodpDir}`);
  console.log(
    `[nodp-check] 文件: ${files.length}，原始节点: ${total}，保留: ${entries.length}，过滤: ${invalidCount}`
  );
  for (const item of fileReports) {
    if (item.error) {
      console.log(`[file] ${item.file}: 解析失败`);
    } else if (item.invalid > 0) {
      console.log(
        `[file] ${item.file}: total=${item.total} kept=${item.kept} invalid=${item.invalid}`
      );
    }
  }
  printList(
    '解析过滤明细',
    invalidDetails.map(
      (item) =>
        `[invalid] ${item.file}:${item.line ?? '?'} ` +
        `${item.name} (${item.type}: ${item.errors.join(', ')})` +
        (opts.verbose && item.content
          ? `\n${item.content
              .split(/\r?\n/)
              .map((line) => `    ${line}`)
              .join('\n')}`
          : '')
    ),
    opts.verbose
  );

  let mihomoResult = { status: 'skipped', reason: '--no-mihomo' };
  if (opts.checkMihomo) {
    const bin = resolveMihomo(opts);
    const runnable = isMihomoRunnable(bin);
    if (!runnable.ok) {
      mihomoResult = {
        status: 'skipped',
        bin,
        reason: `mihomo 不可用: ${runnable.error}`,
      };
    } else {
      console.log(`[mihomo] 使用 ${bin}，开始校验 ${entries.length} 个节点...`);
      mihomoResult = {
        bin,
        version: runnable.version,
        ...(await checkWithMihomo(entries, bin, opts.limit)),
      };
      if (mihomoResult.status === 'ok') {
        console.log(
          mihomoResult.removed.length === 0
            ? `[mihomo] 通过，未发现非法节点（${mihomoResult.checked} 个）`
            : `[mihomo] 通过，剔除 ${mihomoResult.removed.length} 个节点后剩余 ${mihomoResult.checked} 个`
        );
      } else {
        console.error(`[mihomo] 失败: ${mihomoResult.error}`);
      }
      printList(
        'mihomo 剔除明细',
        mihomoResult.removed?.map(
          (item) =>
            `[removed] #${item.index} ${item.file}:${item.line ?? '?'} ` +
            `${item.proxy.name} :: ${item.reason}` +
            (opts.verbose && item.content
              ? `\n${item.content
                  .split(/\r?\n/)
                  .map((line) => `    ${line}`)
                  .join('\n')}`
              : '')
        ) ?? [],
        opts.verbose
      );
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    dir: nodpDir,
    source: opts.source,
    files: fileReports,
    totals: {
      files: files.length,
      total,
      kept: entries.length,
      invalid: invalidCount,
      mihomoRemoved: mihomoResult.removed?.length ?? 0,
    },
    invalid: invalidDetails,
    mihomo: mihomoResult,
  };
  const outPath = opts.out
    ? path.resolve(repoRoot, opts.out)
    : path.join(repoRoot, 'outputs', opts.source, 'nodp-check.report.json');
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(
    `[nodp-check] 报告: ${outPath}（invalid ${invalidCount} 条，mihomo 剔除 ${mihomoResult.removed?.length ?? 0} 条）`
  );

  const parseFailed = fileReports.some((item) => item.error);
  return parseFailed || mihomoResult.status === 'failed' ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`[nodp-check] ${error.message}`);
    process.exitCode = 1;
  });
