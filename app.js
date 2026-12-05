#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import yaml from 'js-yaml';
import { genClashCfg } from './genMihomo.js';
import { mihomoConfig, restartMihomo } from './get_newpac.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SOURCE = 'custom';
const defaultConfig = path.join(__dirname, 'config.yaml');

function usage(availableSources) {
  const sourceList = availableSources.length
    ? availableSources.join(' | ')
    : DEFAULT_SOURCE;
  return `Usage: node app.js [source] [options]

Generate the Clash/Mihomo config using a source from config.yaml.

Arguments:
  source                 source id (default: ${DEFAULT_SOURCE})
                         available: ${sourceList}

Options:
  -s, --source <id>      source id, same as the positional argument
  -c, --config <path>    config.yaml path (default: ${defaultConfig})
      --no-reload        do not reload mihomo after generation
  -h, --help             show this help
`;
}

async function listSources(configPath) {
  try {
    const config = yaml.load(await readFile(configPath, 'utf8')) ?? {};
    return Object.keys(config.sources ?? {});
  } catch {
    return [];
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      source: { type: 'string', short: 's' },
      config: { type: 'string', short: 'c', default: defaultConfig },
      reload: { type: 'boolean', default: !process.env.GITHUB_ACTIONS },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  const configPath = path.resolve(values.config);
  const availableSources = await listSources(configPath);

  if (values.help) {
    process.stdout.write(usage(availableSources));
    return;
  }

  if (values.source && positionals.length > 0) {
    throw new Error('source 只能指定一次：使用位置参数或 --source');
  }
  if (positionals.length > 1) {
    throw new Error(`多余的参数: ${positionals.slice(1).join(' ')}`);
  }

  const source = values.source ?? positionals[0] ?? DEFAULT_SOURCE;
  if (availableSources.length > 0 && !availableSources.includes(source)) {
    throw new Error(
      `未配置 source: ${source}。可用来源: ${availableSources.join(', ')}`
    );
  }

  console.log(`[app] config=${configPath} source=${source}`);
  await genClashCfg({
    configPath,
    source,
    miCfg: mihomoConfig(),
  });

  if (!values.reload) {
    console.log('[app] 已跳过 mihomo 重载');
    return;
  }

  const reloaded = await restartMihomo();
  if (reloaded) {
    console.log('重载mihomo配置成功！');
  } else {
    console.warn('[app] mihomo 重载未成功，请确认内核 API 是否可用');
  }
}

main().catch((error) => {
  console.error(`[app] ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
