import { mkdir, open, readFile, rm, stat, utimes } from 'node:fs/promises';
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

export class StoreLockTimeoutError extends Error {
  readonly code = 'ELOCKTIMEOUT';

  constructor(file: string) {
    super(`等待缓存锁超时: ${file}`);
    this.name = 'StoreLockTimeoutError';
  }
}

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
    const [text, info] = await Promise.all([
      readFile(file, 'utf8'),
      stat(file),
    ]);
    const pid = Number(text.trim().split(/\s+/)[0]);
    if (!isPidAlive(pid)) return true;
    // 心跳通过 utimes 刷新 mtime；内容里的创建时间不再作为唯一依据。
    return Date.now() - info.mtimeMs > staleMs;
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
      // 长测速可能持续数分钟；定期刷新 mtime，避免被其他进程误判为崩溃残留。
      const heartbeatMs = Math.max(50, Math.floor(staleMs / 3));
      const heartbeat = setInterval(() => {
        const now = new Date();
        void utimes(file, now, now).catch(() => {});
      }, heartbeatMs);
      heartbeat.unref?.();
      let released = false;
      return {
        file,
        async release(): Promise<void> {
          if (released) return;
          released = true;
          clearInterval(heartbeat);
          const owner = await readFile(file, 'utf8')
            .then((text) => Number(text.trim().split(/\s+/)[0]))
            .catch(() => NaN);
          if (owner === process.pid) await rm(file, { force: true });
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await lockIsStale(file, staleMs)) {
        await rm(file, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new StoreLockTimeoutError(file);
      }
      await sleep(retryMs);
    }
  }
}
