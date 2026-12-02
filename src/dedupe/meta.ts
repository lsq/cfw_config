import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const NODP_META_FILE = '.nodp-meta.json';

export interface NodpMetaFile {
  version: 1;
  files: Record<string, Record<string, string>>;
}

export type NodpMeta = NodpMetaFile['files'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 写入每个 nodp 文件内「节点 name → provider」的映射。 */
export async function writeNodpMeta(
  dir: string,
  files: NodpMeta
): Promise<void> {
  const data: NodpMetaFile = { version: 1, files };
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, NODP_META_FILE),
    `${JSON.stringify(data, null, 2)}\n`,
    'utf8'
  );
}

export async function readNodpMeta(dir: string): Promise<NodpMeta> {
  const file = path.join(dir, NODP_META_FILE);
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`nodp 元数据不是合法 JSON: ${file}`);
  }
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    !isRecord(data.files)
  ) {
    throw new Error(`nodp 元数据格式不受支持: ${file}`);
  }

  const result: NodpMeta = {};
  for (const [key, value] of Object.entries(data.files)) {
    if (!isRecord(value)) continue;
    const providers: Record<string, string> = {};
    for (const [name, provider] of Object.entries(value)) {
      if (typeof provider === 'string') providers[name] = provider;
    }
    result[key] = providers;
  }
  return result;
}
