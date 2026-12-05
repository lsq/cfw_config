import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_INCREMENTAL, type Config } from '../src/config/schema';

const mocks = vi.hoisted(() => ({
  loadConfig: vi.fn(),
  resolveProviderSource: vi.fn(),
  downloadProviders: vi.fn(),
  dedupeProviders: vi.fn(),
  runSourceTest: vi.fn(),
}));

vi.mock('../src/config/load', () => ({
  loadConfig: mocks.loadConfig,
}));
vi.mock('../src/sources', () => ({
  DEFAULT_SOURCE_ID: 'custom',
  resolveProviderSource: mocks.resolveProviderSource,
}));
vi.mock('../src/downloader', () => ({
  downloadProviders: mocks.downloadProviders,
}));
vi.mock('../src/dedupe/stage', () => ({
  dedupeProviders: mocks.dedupeProviders,
}));
vi.mock('../src/tester/coordinator', () => ({
  runSourceTest: mocks.runSourceTest,
}));

const { run } = await import('../src/pipeline');

function makeConfig(): Config {
  return {
    githubProxyConfig: './githubProxy.yaml',
    downloadDir: './downloads',
    outputDir: './outputs',
    downloadUpdateInterval: 0,
    updateInterval: 0,
    providers: [
      {
        name: 'p',
        type: 'yaml',
        mode: 'normal',
        url: ['https://example.com/a.yaml'],
      },
    ],
    sources: {},
    incremental: DEFAULT_INCREMENTAL,
    group: { by: 'provider' },
    test: {
      engine: 'mihomo',
      mihomoPath: 'mihomo',
      mihomoPaths: { windows: [], linux: [] },
      url: 'https://test.example/204',
      timeout: 5000,
      concurrency: 50,
      cacheFingerprint: true,
    },
  };
}

beforeEach(() => {
  mocks.loadConfig.mockReset();
  mocks.resolveProviderSource.mockReset();
  mocks.downloadProviders.mockReset();
  mocks.dedupeProviders.mockReset();
  mocks.runSourceTest.mockReset();
});

describe('run test overrides', () => {
  it('拒绝非正整数的并发数和超时', async () => {
    await expect(
      run({ config: 'unused.yaml', concurrency: 0 })
    ).rejects.toThrow('concurrency 必须是正整数');
    await expect(run({ config: 'unused.yaml', timeout: -1 })).rejects.toThrow(
      'timeout 必须是正整数'
    );
    expect(mocks.loadConfig).not.toHaveBeenCalled();
  });

  it('把并发数、超时和引擎覆盖应用到有效配置', async () => {
    const config = makeConfig();
    mocks.loadConfig.mockResolvedValue(config);
    mocks.resolveProviderSource.mockResolvedValue({
      id: 'custom',
      setting: { type: 'config' },
      providers: config.providers,
      mainProviders: [],
      config,
    });
    mocks.runSourceTest.mockResolvedValue({ engine: 'tcp', files: [] });

    const summary = await run({
      config: 'config.yaml',
      stage: 'test',
      engine: 'tcp',
      concurrency: 12,
      timeout: 3456,
    });

    const effective = mocks.runSourceTest.mock.calls[0]?.[0] as Config;
    expect(effective.test).toMatchObject({
      engine: 'tcp',
      concurrency: 12,
      timeout: 3456,
    });
    expect(mocks.runSourceTest).toHaveBeenCalledWith(effective, 'custom', {
      engine: 'tcp',
      concurrency: 12,
      timeout: 3456,
      force: undefined,
    });
    expect(summary.test).toEqual({ engine: 'tcp', files: [] });
  });

  it('未提供的覆盖项保留配置值', async () => {
    const config = makeConfig();
    mocks.loadConfig.mockResolvedValue(config);
    mocks.resolveProviderSource.mockResolvedValue({
      id: 'custom',
      setting: { type: 'config' },
      providers: config.providers,
      mainProviders: [],
      config,
    });
    mocks.runSourceTest.mockResolvedValue({ engine: 'mihomo', files: [] });

    await run({ config: 'config.yaml', stage: 'test', concurrency: 12 });

    const effective = mocks.runSourceTest.mock.calls[0]?.[0] as Config;
    expect(effective.test.concurrency).toBe(12);
    expect(effective.test.timeout).toBe(5000);
    expect(effective.test.engine).toBe('mihomo');
  });
});
