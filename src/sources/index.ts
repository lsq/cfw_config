import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { load } from 'js-yaml';
import type { ZodError } from 'zod';
import {
  ProviderListSchema,
  type Config,
  type Provider,
  type Source,
} from '../config/schema';
import { genFlclashNode } from '../utils/fetchFlclashnode';

export const DEFAULT_SOURCE_ID = 'custom';

export interface FlclashProvider {
  name: string;
  type: string;
  url: string[];
}

export interface ResolveSourceDeps {
  /** 测试注入；默认调用 genFlclashNode() */
  genFlclash?: () => Promise<FlclashProvider[]>;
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

function formatZodError(error: ZodError, file: string): string {
  const lines = error.issues.map(
    (issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`
  );
  return `providers 文件校验失败 ${file}\n${lines.join('\n')}`;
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

async function flclashProviders(deps: ResolveSourceDeps): Promise<Provider[]> {
  const generated = await (deps.genFlclash?.() ?? genFlclashNode(undefined));
  if (generated.length === 0) {
    throw new Error('genFlclashNode() 未返回任何 provider');
  }
  const providers = generated.map((item) => ({
    name: item.name,
    type: item.type === 'base64' ? 'base64' : 'yaml',
    url: item.url,
    mode: 'normal' as const,
  }));
  return ProviderListSchema.parse(providers);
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
  } else if (setting.type === 'flclash') {
    providers = await flclashProviders(deps);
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
