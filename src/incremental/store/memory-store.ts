import { BaseNodeStore } from './base-store';

export class MemoryNodeStore extends BaseNodeStore {
  async load(): Promise<void> {
    // 纯内存实现无需加载。
  }

  async flush(): Promise<void> {
    this.markClean();
  }
}
