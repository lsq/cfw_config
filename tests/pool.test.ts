import { describe, expect, it } from 'vitest';
import { pool } from '../src/utils/pool';

describe('pool', () => {
  it('结果顺序与输入一致', async () => {
    const out = await pool([30, 5, 15], 3, async (ms, i) => {
      await new Promise((r) => setTimeout(r, ms));
      return i;
    });
    expect(out).toEqual([0, 1, 2]);
  });

  it('并发数不超过上限', async () => {
    let active = 0;
    let peak = 0;
    await pool(Array.from({ length: 12 }, (_, i) => i), 3, async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
    });
    expect(peak).toBe(3);
  });

  it('空输入', async () => {
    expect(await pool([], 5, async () => 1)).toEqual([]);
  });
});
