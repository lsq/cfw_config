import { a as BaseNodeStore } from "./test-BviDnhnY.mjs";
// src/incremental/store/memory-store.ts
var MemoryNodeStore = class extends BaseNodeStore {
	async load() {}
	async flush() {
		this.markClean();
	}
};
export { MemoryNodeStore as t };
