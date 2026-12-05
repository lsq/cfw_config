import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../../utils/logger';

let sequence = 0;

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export async function readJsonFile(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

/** 读取主文件；主文件损坏时回退 .bak。两者都不存在返回 null。 */
export async function readJsonWithBackup(file: string): Promise<unknown | null> {
  try {
    return await readJsonFile(file);
  } catch (error) {
    logger.warn(
      `[incremental] 无法解析缓存 ${file}: ${(error as Error).message}；尝试 .bak`
    );
  }

  try {
    return await readJsonFile(`${file}.bak`);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    logger.error(
      `[incremental] 备份缓存也无法解析 ${file}.bak: ${(error as Error).message}`
    );
    return null;
  }
}

export interface AtomicWriteOptions {
  /** 覆盖前是否把旧文件复制为 .bak */
  backup?: boolean;
}

export async function atomicWriteJson(
  file: string,
  value: unknown,
  options: AtomicWriteOptions = {}
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  if (options.backup) {
    await copyFile(file, `${file}.bak`).catch((error: unknown) => {
      if (errorCode(error) !== 'ENOENT') throw error;
    });
  }

  const tmp = `${file}.${process.pid}.${++sequence}.tmp`;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(tmp, text, 'utf8');
  try {
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    await writeFile(file, text, 'utf8');
  }
}
