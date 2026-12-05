import { readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { defineConfig } from 'tsdown';

const utilsEntry = Object.fromEntries(
  readdirSync('src/utils')
    .filter((file) => file.endsWith('.ts'))
    .map((file) => [file.slice(0, -3), `src/utils/${file}`]),
);

export default defineConfig({
  name: 'lib',
  entry: {
    index: 'src/index.ts',
    cli: 'src/cli.ts',
    incremental: 'src/incremental/index.ts',
    ...utilsEntry,
  },
  outDir: 'lib',
  format: ['esm', 'cjs'],
  // tsc 生成声明，避免 tsgo/oxc 在同一输入下产生不同成员顺序。
  dts: { generator: 'tsc' },
  sourcemap: false,
  clean: true,
  hash: false,
  platform: 'node',
  target: 'node24',
  outExtensions: ({ format }) =>
    format === 'es'
      ? { js: '.mjs', dts: '.d.mts' }
      : { js: '.js', dts: '.d.ts' },
  onSuccess: async () => {
    // lib 内的 .js 是 CJS，.mjs 是 ESM；旧脚本的 require('./lib/xxx') 继续生效。
    await writeFile('lib/package.json', '{\n  "type": "commonjs"\n}\n');
  },
});
