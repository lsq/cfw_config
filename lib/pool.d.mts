/**
 * 简单的 worker pool：N 个 worker 从队列取任务，没有分批等待。
 * 结果顺序与输入一致。fn 内部请自行 try/catch，抛出的异常会让整体 reject。
 */
export declare function pool<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]>;