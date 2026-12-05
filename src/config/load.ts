import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { load } from 'js-yaml';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import {
  ConfigSchema,
  GithubProxyConfigSchema,
  type Config,
  type GithubProxyConfig,
} from './schema';

function formatZodError(e: ZodError, file: string): string {
  const lines = e.issues.map(
    (i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`
  );
  return `配置文件校验失败 ${file}\n${lines.join('\n')}`;
}

async function readYaml(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new Error(`无法读取配置文件 ${file}: ${(e as Error).message}`);
  }
  return load(text, { json: true });
}

function parseWith<S extends ZodTypeAny>(
  schema: S,
  raw: unknown,
  file: string
): z.output<S> {
  try {
    return schema.parse(raw);
  } catch (e) {
    if (e instanceof ZodError) throw new Error(formatZodError(e, file));
    throw e;
  }
}

/**
 * 读取 config.yaml。其中的相对路径按「配置文件所在目录」解析，返回的路径均为绝对路径。
 */
export async function loadConfig(configPath: string): Promise<Config> {
  const abs = path.resolve(configPath);
  const config = parseWith(ConfigSchema, await readYaml(abs), abs);
  const base = path.dirname(abs);
  const resolveMihomoPath = (value: string): string =>
    /[\\/]/.test(value) ? path.resolve(base, value) : value; // 裸命令名走 PATH
  const mihomoPath = resolveMihomoPath(config.test.mihomoPath);
  const mihomoPaths = {
    windows: config.test.mihomoPaths.windows.map(resolveMihomoPath),
    linux: config.test.mihomoPaths.linux.map(resolveMihomoPath),
  };
  const resolveOptionalPath = (
    value: string | undefined
  ): string | undefined => (value ? path.resolve(base, value) : undefined);
  const incrementalInputDir = resolveOptionalPath(config.incremental.inputDir);
  const incrementalStoreDir = resolveOptionalPath(config.incremental.storeDir);
  const incrementalOutputDir = resolveOptionalPath(config.incremental.outputDir);
  return {
    ...config,
    githubProxyConfig: path.resolve(base, config.githubProxyConfig),
    downloadDir: path.resolve(base, config.downloadDir),
    outputDir: path.resolve(base, config.outputDir),
    sources: Object.fromEntries(
      Object.entries(config.sources).map(([id, source]) => [
        id,
        {
          ...source,
          ...(source.providersFile
            ? { providersFile: path.resolve(base, source.providersFile) }
            : {}),
          ...(source.mainConfig
            ? { mainConfig: path.resolve(base, source.mainConfig) }
            : {}),
          ...(source.module
            ? { module: path.resolve(base, source.module) }
            : {}),
        },
      ])
    ),
    incremental: {
      ...config.incremental,
      ...(incrementalInputDir ? { inputDir: incrementalInputDir } : {}),
      ...(incrementalStoreDir ? { storeDir: incrementalStoreDir } : {}),
      ...(incrementalOutputDir ? { outputDir: incrementalOutputDir } : {}),
    },
    test: { ...config.test, mihomoPath, mihomoPaths },
  };
}

export async function loadGithubProxyConfig(
  file: string
): Promise<GithubProxyConfig> {
  const abs = path.resolve(file);
  const config = parseWith(GithubProxyConfigSchema, await readYaml(abs), abs);
  return {
    ...config,
    cacheFile: path.resolve(path.dirname(abs), config.cacheFile),
  };
}
