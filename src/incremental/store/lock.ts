import { mkdir, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

export interface StoreLock {
  file: string;
  release(): Promise<void>;
}

export interface AcquireLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  retryMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function lockIsStale(file: string, staleMs: number): Promise<boolean> {
  try {
    const text = await readFile(file, 'utf8');
    const [pidText, atText] = text.trim().split(/\s+/);
    const pid = Number(pidText);
    const at = Number(atText);
    if (Number.isFinite(at) && Date.now() - at > staleMs) return true;
    return !isPidAlive(pid);
  } catch {
    return true;
  }
}

/**
 * 单写者锁：open(..., 'wx') 原子创建。超过 staleMs 或 PID 不存在时自动清理。
 * 拿不到锁时等待，超时后抛错。
 */
export async function acquireStoreLock(
  dir: string,
  options: AcquireLockOptions = {}
): Promise<StoreLock> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const staleMs = options.staleMs ?? 30_000;
  const retryMs = options.retryMs ?? 100;
  const file = path.join(dir, '.lock');
  const deadline = Date.now() + timeoutMs;
  await mkdir(dir, { recursive: true });

  for (;;) {
    try {
      const handle = await open(file, 'wx');
      await handle.writeFile(`${process.pid} ${Date.now()}\n`, 'utf8');
      await handle.close();
      return {
        file,
        async release(): Promise<void> {
          await rm(file, { force: true });
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await lockIsStale(file, staleMs)) {
        await rm(file, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`等待缓存锁超时: ${file}`);
      }
      await sleep(retryMs);
    }
  }
}
