import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const Module = require('node:module') as {
  _extensions: Record<
    string,
    (
      module: { _compile(code: string, filename: string): void },
      filename: string
    ) => void
  >;
};
const projectRoot = path.resolve(__dirname, '..');
const defaultJsLoader = Module._extensions['.js'];
const cjsLoader = (
  module: { _compile(code: string, filename: string): void },
  filename: string
): void => {
  const isProjectCjs =
    filename.startsWith(projectRoot) &&
    !filename.includes(`${path.sep}node_modules${path.sep}`) &&
    !filename.includes(`${path.sep}src${path.sep}`) &&
    !filename.includes(`${path.sep}tests${path.sep}`);
  if (isProjectCjs) {
    module._compile(readFileSync(filename, 'utf8'), filename);
    return;
  }
  defaultJsLoader(module, filename);
};

const genClashCfg = vi.fn(async (options: { source: string }) => {
  return `source: ${options.source}\n`;
});

function cacheModule(file: string, exports: unknown): void {
  const resolved = require.resolve(file);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    children: [],
    paths: [],
    exports,
  } as unknown as NodeModule;
}

beforeAll(() => {
  Module._extensions['.js'] = cjsLoader;
  cacheModule('../genMihomo', { genClashCfg });
  cacheModule('../get_newpac', { parseData: vi.fn() });
});

afterAll(() => {
  Module._extensions['.js'] = defaultJsLoader;
  delete require.cache[require.resolve('../parse')];
  delete require.cache[require.resolve('../genMihomo')];
  delete require.cache[require.resolve('../get_newpac')];
});

describe('parse.js source routing', () => {
  it.each(['custom', 'flClashNode', 'jiedian'])(
    '%s profile 路由到同名来源',
    async (name) => {
      genClashCfg.mockClear();
      const parse = require('../parse') as {
        parse(
          raw: string,
          ctx: Record<string, unknown>,
          profile: Record<string, unknown>
        ): Promise<string>;
      };
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        const output = await parse.parse(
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
      expect(genClashCfg).toHaveBeenCalledWith({ source: name });
    }
  );
});
