import { describe, expect, it, vi } from 'vitest';

const sourceOptions = {
  custom: { useTested: false, testBeforeGenerate: false },
  flClashNode: { useTested: false },
  jiedian: { useTested: true, testBeforeGenerate: true },
} as const;

const mocks = vi.hoisted(() => ({
  genClashCfg: vi.fn(async (options: { source: string }) => {
    return `source: ${options.source}\n`;
  }),
}));

vi.mock('../genMihomo.js', () => ({
  genClashCfg: mocks.genClashCfg,
}));
vi.mock('../get_newpac.js', () => ({
  parseData: vi.fn(),
}));

const parseModule = await import('../parse.js');
const { parse } = parseModule;

describe('parse.js source routing', () => {
  it('原生 ESM 同时提供 named/default parse 导出', () => {
    expect(typeof parse).toBe('function');
    expect(parseModule.default.parse).toBe(parse);
  });

  it.each(['custom', 'flClashNode', 'jiedian'])(
    '%s profile 路由到同名来源',
    async (name) => {
      mocks.genClashCfg.mockClear();
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const output = await parse(
          '',
          {
            axios: {},
            yaml: { parse: vi.fn() },
            notify: vi.fn(),
            console,
          },
          { name, url: 'https://example.com/profile', interval: 0 }
        );
        expect(output).toBe(`source: ${name}\n`);
      } finally {
        log.mockRestore();
      }
      expect(mocks.genClashCfg).toHaveBeenCalledWith({
        source: name,
        ...sourceOptions[name as keyof typeof sourceOptions],
      });
    }
  );
});
