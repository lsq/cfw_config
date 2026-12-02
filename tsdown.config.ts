import { readdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { defineConfig } from 'tsdown';

const utilsEntry = Object.fromEntries(
  readdirSync('src/utils')
    .filter((file) => file.endsWith('.ts'))
    .map((file) => [file.slice(0, -3), `src/utils/${file}`]),
);

export default defineConfig([
  {
    name: 'dist',
    entry: ['src/index.ts', 'src/cli.ts'],
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    platform: 'node',
    target: 'node24',
  },
  {
    name: 'lib',
    entry: utilsEntry,
    outDir: 'lib',
    format: ['cjs'],
    dts: false,
    sourcemap: false,
    clean: true,
    platform: 'node',
    target: 'node24',
    outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
    onSuccess: async () => {
      await writeFile('lib/package.json', '{\n  "type": "commonjs"\n}\n');
    },
  },
]);
