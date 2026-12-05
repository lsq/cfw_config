const require_test = require("./test-B8-NF6xQ.js");
// src/incremental/store/memory-store.ts
var MemoryNodeStore = class extends require_test.BaseNodeStore {
	async load() {}
	async flush() {
		this.markClean();
	}
};
Object.defineProperty(exports, "MemoryNodeStore", {
	enumerable: true,
	get: function() {
		return MemoryNodeStore;
	}
});
