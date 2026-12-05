import path from 'node:path';
import type { ClashProxy } from '../../types';
import type { NodeState } from '../types';
import { BaseNodeStore } from './base-store';
import { atomicWriteJson, readJsonWithBackup } from './io';
import {
  migrateNodesFile,
  migrateStateFile,
  NODES_VERSION,
  STATE_VERSION,
} from './migrate';

export interface JsonNodeStoreOptions {
  /** 测试或特殊场景可关闭 .bak 备份 */
  backup?: boolean;
}

export function nodesFile(dir: string): string {
  return path.join(dir, 'nodes.json');
}

export function stateFile(dir: string): string {
  return path.join(dir, 'state.json');
}

export class JsonNodeStore extends BaseNodeStore {
  private readonly backup: boolean;

  constructor(
    readonly dir: string,
    options: JsonNodeStoreOptions = {}
  ) {
    super();
    this.backup = options.backup ?? true;
  }

  async load(): Promise<void> {
    this.states.clear();
    this.nodes.clear();

    const rawNodes = await readJsonWithBackup(nodesFile(this.dir));
    if (rawNodes !== null) {
      const parsed = migrateNodesFile(rawNodes);
      for (const [fp, raw] of Object.entries(parsed.nodes)) {
        this.nodes.set(fp, raw as ClashProxy);
      }
    }

    const rawState = await readJsonWithBackup(stateFile(this.dir));
    if (rawState !== null) {
      const parsed = migrateStateFile(rawState);
      for (const [fp, state] of Object.entries(parsed.states)) {
        this.states.set(fp, state as NodeState);
      }
    }
    this.markClean();
  }

  async flush(): Promise<void> {
    if (this.nodesDirty) {
      await atomicWriteJson(
        nodesFile(this.dir),
        {
          version: NODES_VERSION,
          nodes: Object.fromEntries(this.nodes),
        },
        { backup: this.backup }
      );
      this.nodesDirty = false;
    }
    if (this.statesDirty) {
      await atomicWriteJson(
        stateFile(this.dir),
        {
          version: STATE_VERSION,
          savedAt: Math.floor(Date.now() / 1000),
          states: Object.fromEntries(this.states),
        },
        { backup: this.backup }
      );
      this.statesDirty = false;
    }
  }
}
