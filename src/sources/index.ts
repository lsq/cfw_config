import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { load } from 'js-yaml';
import type { ZodError } from 'zod';
import {
  ProviderListSchema,
  type Config,
  type Provider,
  type Source,
} from '../config/schema';

export const DEFAULT_SOURCE_ID = 'custom';

export interface ResolveSourceDeps {
  /** 测试注入；参数是已解析的本地模块绝对路径 */
  importModule?: (file: string) => Promise<Record<string, unknown>>;
}

export interface ResolvedSource {
  id: string;
  setting: Source;
  providers: Provider[];
  /** method 1 可用的共享主配置 provider（config.providers[].main） */
  mainProviders: Provider[];
  /** providers/outputDir 已按来源覆盖 */
  config: Config;
}

const implicitCustom = (): Source => ({
  type: 'config',
  useTested: false,
  testBeforeGenerate: false,
});

function formatZodError(
  error: ZodError,
  file: string,
  title = 'providers 文件校验失败'
): string {
  const lines = error.issues.map(
    (issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`
  );
  return `${title} ${file}\n${lines.join('\n')}`;
}

export function validateSourceId(id: string): string {
  const value = id.trim();
  if (!value) throw new Error('source 不能为空');
  if (value === '.' || value === '..') {
    throw new Error(`source 不能是 ${value}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new Error(`source 只能包含字母、数字、点、下划线、短横线: ${value}`);
  }
  return value;
}

export function sourceSetting(config: Config, id: string): Source {
  const sourceId = validateSourceId(id);
  const configured = config.sources[sourceId];
  if (configured) return configured;
  if (sourceId === DEFAULT_SOURCE_ID) return implicitCustom();
  throw new Error(
    `未配置 source: ${sourceId}。请在 config.yaml.sources 中添加，或使用 custom`
  );
}

export async function loadProvidersFile(file: string): Promise<Provider[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new Error(`无法读取 providers 文件 ${file}: ${(e as Error).message}`);
  }

  let raw: unknown;
  try {
    raw = load(text, { json: true });
  } catch (e) {
    throw new Error(
      `providers 文件不是合法 YAML ${file}: ${(e as Error).message}`
    );
  }

  try {
    return ProviderListSchema.parse(raw);
  } catch (e) {
    if ((e as ZodError).issues) {
      throw new Error(formatZodError(e as ZodError, file));
    }
    throw e;
  }
}

async function moduleProviders(
  setting: Source,
  sourceId: string,
  deps: ResolveSourceDeps
): Promise<Provider[]> {
  if (!setting.module) {
    throw new Error(`source ${sourceId} 未配置 module`);
  }
  if (!setting.export) {
    throw new Error(`source ${sourceId} 未配置 export`);
  }

  const moduleFile = path.resolve(setting.module);
  let imported: Record<string, unknown>;
  try {
    imported = deps.importModule
      ? await deps.importModule(moduleFile)
      : await import(pathToFileURL(moduleFile).href);
  } catch (error) {
    throw new Error(
      `source ${sourceId} 无法加载模块 ${moduleFile}: ${(error as Error).message}`
    );
  }

  const generator = imported[setting.export];
  if (typeof generator !== 'function') {
    throw new Error(
      `source ${sourceId} 模块 ${moduleFile} 未导出函数: ${setting.export}`
    );
  }

  let generated: unknown;
  try {
    generated = await generator();
  } catch (error) {
    throw new Error(
      `source ${sourceId} 模块 ${setting.export}() 执行失败: ${(error as Error).message}`
    );
  }

  try {
    return ProviderListSchema.parse(generated);
  } catch (error) {
    if ((error as ZodError).issues) {
      throw new Error(
        formatZodError(
          error as ZodError,
          `${moduleFile}#${setting.export}()`,
          'providers 生成结果校验失败'
        )
      );
    }
    throw error;
  }
}

export async function resolveProviderSource(
  config: Config,
  id: string = DEFAULT_SOURCE_ID,
  deps: ResolveSourceDeps = {}
): Promise<ResolvedSource> {
  const sourceId = validateSourceId(id);
  const setting = sourceSetting(config, sourceId);

  let providers: Provider[];
  if (setting.type === 'config') {
    providers = config.providers;
  } else if (setting.type === 'module') {
    providers = await moduleProviders(setting, sourceId, deps);
  } else {
    if (!setting.providersFile) {
      throw new Error(`source ${sourceId} 未配置 providersFile`);
    }
    providers = await loadProvidersFile(setting.providersFile);
  }

  return {
    id: sourceId,
    setting,
    providers,
    mainProviders: config.providers.filter((provider) => provider.main),
    config: {
      ...config,
      providers,
      outputDir: path.join(config.outputDir, sourceId),
    },
  };
}
