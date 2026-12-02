import { afterEach, describe, expect, it } from 'vitest';
import {
  clearSingleFlight,
  singleFlight,
  singleFlightSize,
} from '../src/utils/single-flight';

afterEach(() => {
  clearSingleFlight();
});

describe('singleFlight', () => {
  it('同一 key 的并发任务只执行一次并共享结果', async () => {
    let calls = 0;
    let release!: (value: string) => void;
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    const task = async (): Promise<string> => {
      calls += 1;
      return gate;
    };

    const first = singleFlight('same', task);
    const second = singleFlight('same', task);
    expect(singleFlightSize()).toBe(1);

    release('done');
    await expect(Promise.all([first, second])).resolves.toEqual([
      'done',
      'done',
    ]);
    expect(calls).toBe(1);
    expect(singleFlightSize()).toBe(0);
  });

  it('失败后清理表中的记录，下次调用重新执行', async () => {
    let calls = 0;
    await expect(
      singleFlight('fail', async () => {
        calls += 1;
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(singleFlightSize()).toBe(0);

    await expect(
      singleFlight('fail', async () => {
        calls += 1;
        return 'ok';
      })
    ).resolves.toBe('ok');
    expect(calls).toBe(2);
  });

  it('不同 key 互不阻塞', async () => {
    const first = singleFlight('a', async () => 'a');
    const second = singleFlight('b', async () => 'b');
    await expect(Promise.all([first, second])).resolves.toEqual(['a', 'b']);
  });

  it('任务同步抛错也会作为 rejected Promise 返回', async () => {
    await expect(
      singleFlight('sync', () => {
        throw new Error('sync');
      })
    ).rejects.toThrow('sync');
    expect(singleFlightSize()).toBe(0);
  });
});
