/**
 * 同一 key 的并发任务只执行一次，所有调用共享同一个 Promise。
 * 任务结束后立即从表中移除，失败不会留下永久缓存。
 */
export declare function singleFlight<T>(key: string, task: () => Promise<T>): Promise<T>;
/** 测试用：清空进行中的请求，避免用例之间互相影响。 */
export declare function clearSingleFlight(): void;
/** 测试用：查看当前进行中的请求数。 */
export declare function singleFlightSize(): number;