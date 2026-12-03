#!/usr/bin/env node
import { Command } from 'commander';
import { loadConfig } from './config/load';
import { getRankedGithubProxies } from './middleware/github-proxy';
import type { Stage } from './pipeline';
import { logger } from './utils/logger';

const program = new Command();
program.name('clash-aggregator').description('聚合、去重并测试 Clash 节点');

function addCommon(cmd: Command): Command {
  return cmd
    .option('-c, --config <path>', 'config.yaml 路径', './config.yaml')
    .option(
      '--source <id>',
      '节点来源：custom | flClashNode | jiedian',
      'custom'
    )
    .option(
      '--no-skip-api-failed',
      '不跳过 API 标记为失败的 GitHub 代理，让它们也参与本机测速'
    );
}

/** 只有用户在命令行明确给了 --no-skip-api-failed 才覆盖配置文件 */
function skipApiFailedOf(cmd: Command): boolean | undefined {
  return cmd.getOptionValueSource('skipApiFailed') === 'cli'
    ? (cmd.opts().skipApiFailed as boolean)
    : undefined;
}

addCommon(program.command('run'))
  .description('运行完整流水线（download → dedupe → test）')
  .option(
    '--from <stage>',
    '从指定阶段开始运行到结束：download | dedupe | test'
  )
  .option('--group-by <by>', '覆盖分组方式：provider | region | type')
  .option('--engine <engine>', '覆盖测速引擎：mihomo | tcp')
  .option('--force', '强制重新测试 Stage 3 节点，忽略测速缓存')
  .action(async function (this: Command) {
    const o = this.opts();
    const { run } = await import('./pipeline');
    await run({
      config: o.config,
      source: o.source,
      from: o.from as Stage | undefined,
      groupBy: o.groupBy,
      engine: o.engine,
      force: Boolean(o.force),
      skipApiFailed: skipApiFailedOf(this),
    });
  });

for (const stage of ['download', 'dedupe', 'test'] as const) {
  const cmd = addCommon(program.command(stage)).description(
    `只运行 ${stage} 阶段`
  );
  if (stage === 'dedupe')
    cmd.option('--group-by <by>', '覆盖分组方式：provider | region | type');
  if (stage === 'test') {
    cmd
      .option('--engine <engine>', '覆盖测速引擎：mihomo | tcp')
      .option('--force', '强制重新测试 Stage 3 节点，忽略测速缓存');
  }
  cmd.action(async function (this: Command) {
    const o = this.opts();
    const { run } = await import('./pipeline');
    await run({
      config: o.config,
      source: o.source,
      stage,
      groupBy: o.groupBy,
      engine: o.engine,
      force: Boolean(o.force),
      skipApiFailed: skipApiFailedOf(this),
    });
  });
}

addCommon(program.command('proxy'))
  .description('只输出按本机延迟排序的 GitHub 代理')
  .option(
    '-g, --github-proxy <path>',
    '直接指定 githubProxy.yaml（不读 config.yaml）'
  )
  .option('--json', '以 JSON 输出')
  .action(async function (this: Command) {
    const o = this.opts();
    const file: string =
      o.githubProxy ?? (await loadConfig(o.config)).githubProxyConfig;
    const list = await getRankedGithubProxies(file, {
      skipApiFailed: skipApiFailedOf(this),
    });
    if (o.json) console.log(JSON.stringify(list, null, 2));
    else
      for (const p of list)
        console.log(
          `${String(p.latency).padStart(5)} ms  ${p.url}  (${p.sources.join(', ')})`
        );
  });

program.parseAsync().catch((e: unknown) => {
  logger.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
