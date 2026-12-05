import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigSchema } from '../src/config/schema';
import {
  hashFile,
  hashText,
  manifestFile,
  providersHash,
  readTestedManifest,
  testConfigHash,
  writeTestedManifest,
  type TestedManifest,
} from '../src/tester/manifest';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'manifest-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

const config = ConfigSchema.parse({
  providers: [
    {
      name: 'p',
      type: 'yaml',
      url: ['https://example.com/p.yaml'],
    },
  ],
});

describe('tested manifest', () => {
  it('manifest 写法与读取一致', async () => {
    const dir = await tempDir();
    const yaml = path.join(dir, 'p_tested.yaml');
    const report = path.join(dir, 'p_tested.report.json');
    await writeFile(yaml, 'proxies: []\n', 'utf8');
    await writeFile(report, '{"ok":0}\n', 'utf8');

    const manifest: TestedManifest = {
      version: 1,
      source: 'custom',
      epoch: 3,
      generatedAt: new Date().toISOString(),
      providersHash: providersHash(config.providers),
      testHash: testConfigHash(config),
      files: [
        {
          key: 'p',
          yaml: 'p_tested.yaml',
          report: 'p_tested.report.json',
          total: 0,
          ok: 0,
          bypassed: 0,
          engine: 'tcp',
          sha256: await hashFile(yaml),
          reportSha256: await hashFile(report),
        },
      ],
    };
    await writeTestedManifest(dir, manifest);

    await expect(readTestedManifest(dir)).resolves.toEqual(manifest);
    expect(JSON.parse(await readFile(manifestFile(dir), 'utf8'))).toEqual(
      manifest
    );
  });

  it('manifest 不存在返回 null，损坏时报错', async () => {
    const dir = await tempDir();
    await expect(readTestedManifest(dir)).resolves.toBeNull();
    await writeFile(manifestFile(dir), '{bad', 'utf8');
    await expect(readTestedManifest(dir)).rejects.toThrow(/合法 JSON/);
  });

  it('provider 配置、main 标记和关键测速配置参与 hash，mihomo 路径不参与', () => {
    const baseProvidersHash = providersHash(config.providers);
    expect(
      providersHash([
        {
          ...config.providers[0]!,
          main: true,
        },
      ])
    ).not.toBe(baseProvidersHash);
    expect(
      providersHash([
        {
          ...config.providers[0]!,
          mode: 'unused',
        },
      ])
    ).not.toBe(baseProvidersHash);

    const baseTestHash = testConfigHash(config);
    expect(
      testConfigHash({
        ...config,
        test: { ...config.test, mihomoPath: '/opt/mihomo' },
      })
    ).toBe(baseTestHash);
    expect(
      testConfigHash({
        ...config,
        test: {
          ...config.test,
          mihomoPaths: { windows: ['C:/mihomo.exe'], linux: [] },
        },
      })
    ).toBe(baseTestHash);
    expect(
      testConfigHash({
        ...config,
        test: { ...config.test, concurrency: 99 },
      })
    ).not.toBe(baseTestHash);
  });

  it('hashText 稳定', () => {
    expect(hashText('abc')).toBe(hashText('abc'));
    expect(hashText('abc')).not.toBe(hashText('abd'));
  });
});
