const inflight = new Map<string, Promise<unknown>>();

/**
 * 同一 key 的并发任务只执行一次，所有调用共享同一个 Promise。
 * 任务结束后立即从表中移除，失败不会留下永久缓存。
 */
export function singleFlight<T>(
  key: string,
  task: () => Promise<T>
): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const promise = Promise.resolve()
    .then(task)
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

/** 测试用：清空进行中的请求，避免用例之间互相影响。 */
export function clearSingleFlight(): void {
  inflight.clear();
}

/** 测试用：查看当前进行中的请求数。 */
export function singleFlightSize(): number {
  return inflight.size;
}
