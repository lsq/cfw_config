import { describe, expect, it } from 'vitest';
import type { TaggedProxy } from '../src/dedupe';
import { compileRegionRules, groupProxies, regionOf } from '../src/grouper';

const T = (name: string, provider = 'p', type = 'ss'): TaggedProxy => ({
  provider,
  proxy: { name, type, server: 's', port: 1 },
});

describe('regionOf', () => {
  const rules = compileRegionRules();
  it.each([
    ['🇭🇰 香港 01', 'HK'],
    ['HK-03', 'HK'],
    ['Taiwan Hinet', 'TW'],
    ['日本东京', 'JP'],
    ['SG | Singapore', 'SG'],
    ['US-LosAngeles', 'US'],
    ['美国 USA 02', 'US'],
    ['KR Seoul', 'KR'],
    ['UK London', 'UK'],
    ['GB-01', 'UK'],
  ])('%s → %s', (name, want) => {
    expect(regionOf(name, rules)).toBe(want);
  });
  it('拉丁缩写不误伤其他单词', () => {
    expect(regionOf('Russia 01', rules)).toBe('other');
    expect(regionOf('Husky node', rules)).toBe('other');
    expect(regionOf('Germany', rules)).toBe('other');
  });
  it('自定义规则覆盖同名内置规则并可新增', () => {
    const r = compileRegionRules({ HK: 'XG', DE: '德国|Germany' });
    expect(regionOf('XG 01', r)).toBe('HK');
    expect(regionOf('香港', r)).toBe('other');
    expect(regionOf('Germany', r)).toBe('DE');
  });
  it('非法正则给出明确错误', () => {
    expect(() => compileRegionRules({ X: '(' })).toThrow(/regionRules\.X/);
  });
});

describe('groupProxies', () => {
  const items = [T('HK 1', 'a', 'vmess'), T('US 1', 'b', 'ss'), T('HK 2', 'a', 'ss'), T('Other', 'b', 'vmess')];
  it('provider（默认）：保持首次出现顺序', () => {
    const g = groupProxies(items, 'provider');
    expect([...g.keys()]).toEqual(['a', 'b']);
    expect(g.get('a')!.map((p) => p.name)).toEqual(['HK 1', 'HK 2']);
  });
  it('region', () => {
    const g = groupProxies(items, 'region');
    expect([...g.keys()]).toEqual(['HK', 'US', 'other']);
    expect(g.get('HK')).toHaveLength(2);
  });
  it('type', () => {
    const g = groupProxies(items, 'type');
    expect([...g.keys()]).toEqual(['vmess', 'ss']);
  });
});
