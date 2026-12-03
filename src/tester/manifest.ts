import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config, Provider } from '../config/schema';
import type { Engine } from './types';

export const TESTED_MANIFEST_FILE = '.manifest.json';
let tmpSequence = 0;

export interface TestedManifestFile {
  key: string;
  yaml: string;
  report: string;
  total: number;
  ok: number;
  bypassed: number;
  engine: Engine;
  sha256: string;
  reportSha256: string;
}

export interface TestedManifest {
  version: 1;
  source: string;
  epoch: number;
  generatedAt: string;
  providersHash: string;
  testHash: string;
  files: TestedManifestFile[];
}

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function providersHash(providers: readonly Provider[]): string {
  return hashText(
    JSON.stringify(
      providers.map((provider) => ({
        name: provider.name,
        type: provider.type,
        url: provider.url,
        mode: provider.mode,
        main: Boolean(provider.main),
      }))
    )
  );
}

export function testConfigHash(config: Config): string {
  return hashText(
    JSON.stringify({
      engine: config.test.engine,
      url: config.test.url,
      timeout: config.test.timeout,
      concurrency: config.test.concurrency,
      cacheFingerprint: config.test.cacheFingerprint,
      mihomoPath: config.test.mihomoPath,
      mihomoPaths: config.test.mihomoPaths,
      groupBy: config.group.by,
    })
  );
}

export function manifestFile(dir: string): string {
  return path.join(dir, TESTED_MANIFEST_FILE);
}

export async function writeFileAtomic(
  file: string,
  text: string
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${++tmpSequence}.tmp`;
  await writeFile(tmp, text, 'utf8');
  try {
    await rename(tmp, file);
  } catch {
    await rm(tmp, { force: true }).catch(() => undefined);
    await writeFile(file, text, 'utf8');
  }
}

export async function writeTestedManifest(
  dir: string,
  manifest: TestedManifest
): Promise<void> {
  await writeFileAtomic(
    manifestFile(dir),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEngine(value: unknown): value is Engine {
  return value === 'mihomo' || value === 'tcp';
}

function parseFile(value: unknown): TestedManifestFile | null {
  if (!isRecord(value)) return null;
  const {
    key,
    yaml,
    report,
    total,
    ok,
    bypassed,
    engine,
    sha256,
    reportSha256,
  } = value;
  if (
    typeof key !== 'string' ||
    typeof yaml !== 'string' ||
    typeof report !== 'string' ||
    typeof total !== 'number' ||
    typeof ok !== 'number' ||
    typeof bypassed !== 'number' ||
    !isEngine(engine) ||
    typeof sha256 !== 'string' ||
    typeof reportSha256 !== 'string'
  ) {
    return null;
  }
  return {
    key,
    yaml,
    report,
    total,
    ok,
    bypassed,
    engine,
    sha256,
    reportSha256,
  };
}

export async function readTestedManifest(
  dir: string
): Promise<TestedManifest | null> {
  let raw: string;
  try {
    raw = await readFile(manifestFile(dir), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`tested manifest 不是合法 JSON: ${manifestFile(dir)}`);
  }
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    typeof data.source !== 'string' ||
    typeof data.epoch !== 'number' ||
    typeof data.generatedAt !== 'string' ||
    typeof data.providersHash !== 'string' ||
    typeof data.testHash !== 'string' ||
    !Array.isArray(data.files)
  ) {
    throw new Error(`tested manifest 格式不受支持: ${manifestFile(dir)}`);
  }

  const files: TestedManifestFile[] = [];
  for (const value of data.files) {
    const file = parseFile(value);
    if (file) files.push(file);
  }
  return {
    version: 1,
    source: data.source,
    epoch: data.epoch,
    generatedAt: data.generatedAt,
    providersHash: data.providersHash,
    testHash: data.testHash,
    files,
  };
}

export async function hashFile(file: string): Promise<string> {
  return hashText(await readFile(file, 'utf8'));
}
