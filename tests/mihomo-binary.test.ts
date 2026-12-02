import { describe, expect, it } from 'vitest';
import {
  mihomoCandidates,
  resolveMihomoBinary,
} from '../src/tester/mihomo-binary';

const test = {
  mihomoPath: 'mihomo',
  mihomoPaths: {
    windows: ['C:/tools/a.exe', 'C:/tools/b.exe'],
    linux: ['/opt/a/mihomo', '/opt/b/mihomo'],
  },
};

describe('mihomo binary selection', () => {
  it('Windows 优先按数组顺序找，找不到再用 PATH', () => {
    expect(
      resolveMihomoBinary(test, {
        platform: 'win32',
        isAvailable: (binary) => binary === 'C:/tools/b.exe',
      })
    ).toEqual({ binary: 'C:/tools/b.exe', source: 'windows' });

    expect(
      resolveMihomoBinary(test, {
        platform: 'win32',
        isAvailable: (binary) => binary === 'mihomo',
      })
    ).toEqual({ binary: 'mihomo', source: 'path' });
  });

  it('Linux 优先按数组顺序找，找不到再用 PATH', () => {
    expect(
      resolveMihomoBinary(test, {
        platform: 'linux',
        isAvailable: (binary) => binary === '/opt/b/mihomo',
      })
    ).toEqual({ binary: '/opt/b/mihomo', source: 'linux' });
  });

  it('数组为空时回退 mihomoPath，再回退 PATH', () => {
    const empty = {
      mihomoPath: './local/mihomo',
      mihomoPaths: { windows: [], linux: [] },
    };
    expect(
      resolveMihomoBinary(empty, {
        isAvailable: (binary) => binary === './local/mihomo',
      })
    ).toEqual({ binary: './local/mihomo', source: 'mihomoPath' });
    expect(
      resolveMihomoBinary(empty, {
        isAvailable: (binary) => binary === 'mihomo',
      })
    ).toEqual({ binary: 'mihomo', source: 'path' });
  });

  it('候选去重且保留首次出现的来源', () => {
    const duplicated = {
      mihomoPath: '/opt/a/mihomo',
      mihomoPaths: { windows: [], linux: ['/opt/a/mihomo'] },
    };
    expect(mihomoCandidates(duplicated, 'linux')).toEqual([
      { binary: '/opt/a/mihomo', source: 'linux' },
      { binary: 'mihomo', source: 'path' },
    ]);
  });

  it('全部不可用时返回 null', () => {
    expect(
      resolveMihomoBinary(test, {
        platform: 'linux',
        isAvailable: () => false,
      })
    ).toBeNull();
  });
});
