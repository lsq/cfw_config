Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
// src/utils/pool.ts
/**
* 简单的 worker pool：N 个 worker 从队列取任务，没有分批等待。
* 结果顺序与输入一致。fn 内部请自行 try/catch，抛出的异常会让整体 reject。
*/
async function pool(items, concurrency, fn) {
	const results = new Array(items.length);
	let next = 0;
	const worker = async () => {
		for (;;) {
			const i = next++;
			if (i >= items.length) return;
			results[i] = await fn(items[i], i);
		}
	};
	const n = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
	await Promise.all(Array.from({ length: n }, worker));
	return results;
}
exports.pool = pool;
