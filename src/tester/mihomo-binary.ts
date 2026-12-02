import type { Config } from '../config/schema';
import { isMihomoAvailable, type MihomoDeps } from './mihomo';

export type MihomoBinarySource = 'windows' | 'linux' | 'mihomoPath' | 'path';

export interface MihomoBinarySelection {
  binary: string;
  source: MihomoBinarySource;
}

type MihomoPathConfig = Pick<Config['test'], 'mihomoPath' | 'mihomoPaths'>;

/**
 * 候选顺序：
 * 1. 当前平台的 mihomoPaths 数组（按配置顺序）
 * 2. 兼容旧配置的 mihomoPath
 * 3. PATH 中的 mihomo
 */
export function mihomoCandidates(
  test: MihomoPathConfig,
  platform: NodeJS.Platform = process.platform
): MihomoBinarySelection[] {
  const osKey: 'windows' | 'linux' = platform === 'win32' ? 'windows' : 'linux';
  const out: MihomoBinarySelection[] = [];

  for (const binary of test.mihomoPaths[osKey]) {
    out.push({ binary, source: osKey });
  }

  const legacy = test.mihomoPath.trim();
  if (legacy && legacy !== 'mihomo') {
    out.push({ binary: legacy, source: 'mihomoPath' });
  }
  if (!out.some((item) => item.binary === 'mihomo')) {
    out.push({ binary: 'mihomo', source: 'path' });
  }

  const seen = new Set<string>();
  return out.filter((item) => {
    if (seen.has(item.binary)) return false;
    seen.add(item.binary);
    return true;
  });
}

export function resolveMihomoBinary(
  test: MihomoPathConfig,
  options: {
    platform?: NodeJS.Platform;
    deps?: MihomoDeps;
    isAvailable?: (binary: string) => boolean;
  } = {}
): MihomoBinarySelection | null {
  const isAvailable =
    options.isAvailable ??
    ((binary: string) => isMihomoAvailable(binary, options.deps));

  for (const candidate of mihomoCandidates(test, options.platform)) {
    if (isAvailable(candidate.binary)) return candidate;
  }
  return null;
}
