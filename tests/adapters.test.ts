import { describe, expect, it } from 'vitest';
import { getByPath, parseJsonSource } from '../src/middleware/github-proxy/adapters/json';
import { extractExportedArray, parseTsArraySource } from '../src/middleware/github-proxy/adapters/ts-array';
import type { JsonSource, TsArraySource } from '../src/config/schema';

const jsonSrc = (over: Partial<JsonSource>): JsonSource => ({
  name: 't',
  type: 'json',
  api: 'https://x.com/api',
  path: '',
  urlField: 'url',
  okValues: ['ok', 'success'],
  latencyField: 'latency',
  ...over,
});

describe('getByPath', () => {
  it('点路径与数组下标', () => {
    expect(getByPath({ a: { b: [{ c: 1 }] } }, 'a.b.0.c')).toBe(1);
    expect(getByPath({ a: 1 }, '')).toEqual({ a: 1 });
    expect(getByPath({ a: 1 }, 'x.y')).toBeUndefined();
  });
});

describe('parseJsonSource', () => {
  it('hiwiki 形态：mirrors + base + status ok', () => {
    const data = {
      updatedAt: 'x',
      mirrors: [
        { key: 'a', base: 'https://git.yylx.win/', status: 'ok', latency: 189 },
        { key: 'b', base: 'https://bad.example/', status: 'timeout', latency: 9999 },
      ],
    };
    const out = parseJsonSource(
      jsonSrc({ name: 'hiwiki', path: 'mirrors', urlField: 'base', statusField: 'status', okValues: ['ok'] }),
      data,
    );
    expect(out).toEqual([
      { url: 'https://git.yylx.win/', source: 'hiwiki', apiStatus: 'ok', apiLatency: 189 },
      { url: 'https://bad.example/', source: 'hiwiki', apiStatus: 'failed', apiLatency: 9999 },
    ]);
  });
  it('mxg 形态：data + url + status success/failed', () => {
    const data = {
      data: [
        { name: 'llkk.cc', url: 'https://gh.llkk.cc', status: 'failed', latency: 19513 },
        { name: 'yylx.win', url: 'https://git.yylx.win', status: 'success', latency: 773 },
      ],
    };
    const out = parseJsonSource(jsonSrc({ path: 'data', statusField: 'status', okValues: ['success'] }), data);
    expect(out.map((x) => x.apiStatus)).toEqual(['failed', 'ok']);
  });
  it('没有 statusField 时 apiStatus 为 undefined；缺 url 的元素被跳过', () => {
    const out = parseJsonSource(jsonSrc({ path: 'list' }), { list: [{ url: 'a.com' }, { nope: 1 }, 'b.com'] });
    expect(out).toHaveLength(2);
    expect(out[0]!.apiStatus).toBeUndefined();
  });
  it('path 取不到数组时报错', () => {
    expect(() => parseJsonSource(jsonSrc({ path: 'x' }), { x: {} })).toThrow(/不是数组/);
  });
});

const tsSrc: TsArraySource = {
  name: 'ghproxy-next',
  type: 'ts-array',
  api: 'https://github.com/o/r/blob/main/nodes.ts',
  export: 'PROXY_NODES',
  urlField: 'value',
};

const NODES_TS = `
import type { DomainNode } from "./types";

// 注释里有 ] 和 [ 不应影响配对
export const OTHER = [1, 2];

/* block ] comment */
export const PROXY_NODES: Partial<DomainNode>[] = [
  { label: "contribute", value: "gh.dpik.top" },
  { label: 'it\\'s ] tricky', value: 'github.tbap.top', },  // 行尾注释 ]
  { label: \`tpl\`, value: "x.example" },
];

export const AFTER = ["no"];
`;

describe('ts-array adapter', () => {
  it('截出目标数组并解析，取 value 字段', () => {
    const out = parseTsArraySource(tsSrc, NODES_TS);
    expect(out.map((x) => x.url)).toEqual(['gh.dpik.top', 'github.tbap.top', 'x.example']);
    expect(out.every((x) => x.source === 'ghproxy-next')).toBe(true);
  });
  it('字符串里的方括号不影响配对', () => {
    const lit = extractExportedArray(NODES_TS, 'PROXY_NODES');
    expect(lit.startsWith('[')).toBe(true);
    expect(lit.endsWith(']')).toBe(true);
    expect(lit).not.toContain('AFTER');
  });
  it('找不到导出 / 不是数组时报错', () => {
    expect(() => extractExportedArray(NODES_TS, 'NOPE')).toThrow(/找不到/);
    expect(() => extractExportedArray('export const X = {a:1}', 'X')).toThrow(/不是数组/);
  });
  it('模板字符串含 ${} 插值时明确报错', () => {
    const source = `
export const PROXY_NODES = [
  { label: "x", value: \`https://\${HOST}/gh\` },
];
`;
    expect(() => parseTsArraySource(tsSrc, source)).toThrow(/插值/);
  });
});
