import type { ClashProxy } from '../../types';
import { stableStringify } from '../fingerprint';
import type { NodeState, NodeStore, StoreItem } from '../types';

export abstract class BaseNodeStore implements NodeStore {
  protected readonly states = new Map<string, NodeState>();
  protected readonly nodes = new Map<string, ClashProxy>();
  protected statesDirty = false;
  protected nodesDirty = false;

  abstract load(): Promise<void>;
  abstract flush(): Promise<void>;

  get(fp: string): NodeState | undefined {
    return this.states.get(fp);
  }

  all(): IterableIterator<NodeState> {
    return this.states.values();
  }

  getRaw(fp: string): ClashProxy | undefined {
    return this.nodes.get(fp);
  }

  upsertMany(items: readonly StoreItem[], now: number): void {
    for (const { fp, raw } of items) {
      const existing = this.states.get(fp);
      const previous = this.nodes.get(fp);
      if (!existing) {
        this.states.set(fp, {
          fp,
          server: String(raw.server ?? ''),
          type: String(raw.type ?? ''),
          firstSeen: now,
          lastSeen: now,
          lastTest: null,
          lastOk: null,
          testCnt: 0,
          okCnt: 0,
          failStreak: 0,
          delayEwma: null,
          speedEwma: null,
          nextTest: 0,
        });
        this.statesDirty = true;
      } else {
        existing.lastSeen = now;
        existing.server = String(raw.server ?? existing.server);
        existing.type = String(raw.type ?? existing.type);
        this.statesDirty = true;
      }

      if (
        !previous ||
        stableStringify(previous) !== stableStringify(raw)
      ) {
        this.nodes.set(fp, raw);
        this.nodesDirty = true;
      }
    }
  }

  update(fp: string, patch: Partial<NodeState>): void {
    const state = this.states.get(fp);
    if (!state) return;
    this.states.set(fp, { ...state, ...patch, fp });
    this.statesDirty = true;
  }

  deleteMany(fps: readonly string[]): void {
    for (const fp of fps) {
      const deletedState = this.states.delete(fp);
      const deletedNode = this.nodes.delete(fp);
      this.statesDirty = this.statesDirty || deletedState;
      this.nodesDirty = this.nodesDirty || deletedNode;
    }
  }

  protected markClean(): void {
    this.statesDirty = false;
    this.nodesDirty = false;
  }

  protected hasDirty(): boolean {
    return this.statesDirty || this.nodesDirty;
  }
}
