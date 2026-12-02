import { spawnSync } from 'node:child_process';

const bindingByArch = {
  x64: '@rolldown/binding-win32-x64-msvc',
  arm64: '@rolldown/binding-win32-arm64-msvc',
};

const variables = process.config?.variables;
const usesGnuBinding =
  process.platform === 'win32' &&
  (variables?.shlib_suffix === 'dll.a' || variables?.node_target_type === 'shared_library');
const binding = bindingByArch[process.arch];

if (usesGnuBinding && binding && !process.env.NAPI_RS_NATIVE_LIBRARY_PATH) {
  process.env.NAPI_RS_NATIVE_LIBRARY_PATH = binding;
}

const [entry, ...args] = process.argv.slice(2);
if (!entry) {
  console.error('Usage: node scripts/run-with-rolldown-binding.mjs <entry.mjs> [...args]');
  process.exit(1);
}

const result = spawnSync(process.execPath, [entry, ...args], {
  stdio: 'inherit',
  env: process.env,
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
