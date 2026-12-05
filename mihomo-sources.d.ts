export const MANIFEST_FILE: string;
export const DEFAULT_SOURCE_ID: string;

export interface ResolvedMihomoSource {
  id: string;
  setting: Record<string, unknown>;
  providers: Array<Record<string, unknown>>;
  configDir: string;
  downloadDir: string;
  outputDir: string;
  testedDir: string;
  mainConfig?: string;
  useTested: boolean;
  testBeforeGenerate: boolean;
}

export interface TestedSnapshot {
  manifest: {
    source: string;
    providersHash: string;
    testHash: string;
    generatedAt: string;
    [key: string]: unknown;
  };
  files: Array<Record<string, unknown>>;
}

export function hashText(text: string): string;
export function providersHash(providers: unknown[]): string;
export function testConfigHash(config: unknown, configDir?: string): string;
export function normalizeProviders(
  raw: unknown,
  file: string
): Array<Record<string, unknown>>;
export function loadProvidersFile(
  file: string
): Promise<Array<Record<string, unknown>>>;
export function sourceSetting(
  config: Record<string, unknown>,
  sourceId: string
): Record<string, unknown>;
export function resolveMihomoSource(options: {
  config: unknown;
  configPath: string;
  sourceId?: string;
}): Promise<ResolvedMihomoSource>;
export function readTestedSnapshot(
  testedDir: string
): Promise<TestedSnapshot | null>;
export function snapshotAgeMs(snapshot: TestedSnapshot): number;
export function isSnapshotFresh(
  snapshot: TestedSnapshot | null | undefined,
  expected: { source: string; providersHash: string; testHash: string },
  updateInterval: number
): boolean;
