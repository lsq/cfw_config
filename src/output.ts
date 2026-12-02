import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dump } from 'js-yaml';
import { parseClashYaml } from './parser/yaml';
import type { ClashProxy } from './types';

export function toYaml(proxies: readonly ClashProxy[]): string {
  // noRefs：同一对象多次出现时也不生成 &ref 锚点；lineWidth -1：不折行
  return dump({ proxies }, { noRefs: true, lineWidth: -1 });
}

export async function writeProxyFile(file: string, proxies: readonly ClashProxy[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, toYaml(proxies), 'utf8');
}

export async function readProxyFile(file: string): Promise<ClashProxy[]> {
  return parseClashYaml(await readFile(file, 'utf8'));
}

/** 列出目录下匹配后缀的文件名（排序）；目录不存在返回空数组。 */
export async function listFiles(dir: string, suffix: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(suffix)).sort();
  } catch {
    return [];
  }
}

/** 删除目录下匹配后缀的旧产物，避免切换分组方式后残留过期文件。 */
export async function cleanFiles(dir: string, suffixes: readonly string[]): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    names.filter((f) => suffixes.some((s) => f.endsWith(s))).map((f) => rm(path.join(dir, f), { force: true })),
  );
}
