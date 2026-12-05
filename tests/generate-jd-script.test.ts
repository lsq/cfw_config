import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const script = path.resolve('scripts/generate-jd-from-nodes-data.mjs');
const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'generate-jd-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});

describe('generate-jd-from-nodes-data.mjs', () => {
  it('按 repo_name 分组 source_pages 并生成 jd.yaml', async () => {
    const dir = await tempDir();
    const jsonFile = path.join(dir, 'nodes-data.json');
    const output = path.join(dir, 'jd.yaml');
    await writeFile(
      jsonFile,
      JSON.stringify({
        source_pages: {
          'https://raw.githubusercontent.com/a/repo/main/a.yaml': 'repo-a',
          'https://raw.githubusercontent.com/a/repo/main/a.txt': 'repo-a',
          'https://raw.githubusercontent.com/b/repo/main/b.yml': 'repo-b',
        },
      }),
      'utf8'
    );

    await execFileAsync(process.execPath, [
      script,
      '--json',
      jsonFile,
      '--output',
      output,
    ]);

    const providers = load(await readFile(output, 'utf8')) as Array<{
      name: string;
      type: string;
      mode: string;
      url: string[];
    }>;
    expect(providers).toEqual([
      {
        name: 'repo-a',
        type: 'base64',
        mode: 'normal',
        url: [
          'https://raw.githubusercontent.com/a/repo/main/a.yaml',
          'https://raw.githubusercontent.com/a/repo/main/a.txt',
        ],
      },
      {
        name: 'repo-b',
        type: 'yaml',
        mode: 'normal',
        url: ['https://raw.githubusercontent.com/b/repo/main/b.yml'],
      },
    ]);
  });

  it('从 HTML 重新提取 nodes-data 并生成 jd.yaml', async () => {
    const dir = await tempDir();
    const htmlFile = path.join(dir, 'jiedianleida.html');
    const jsonFile = path.join(dir, 'nodes-data.json');
    const output = path.join(dir, 'jd.yaml');
    await writeFile(
      htmlFile,
      `<!doctype html>
<script id="nodes-data" type="application/json">
{"source_pages":{"https://raw.githubusercontent.com/c/repo/main/c.txt":"repo-c"}}
</script>
`,
      'utf8'
    );

    await execFileAsync(process.execPath, [
      script,
      '--html',
      htmlFile,
      '--json',
      jsonFile,
      '--output',
      output,
    ]);

    const extracted = JSON.parse(await readFile(jsonFile, 'utf8')) as {
      source_pages: Record<string, string>;
    };
    expect(extracted.source_pages).toEqual({
      'https://raw.githubusercontent.com/c/repo/main/c.txt': 'repo-c',
    });

    const providers = load(await readFile(output, 'utf8')) as Array<{
      name: string;
      type: string;
      url: string[];
    }>;
    expect(providers).toEqual([
      {
        name: 'repo-c',
        type: 'base64',
        mode: 'normal',
        url: ['https://raw.githubusercontent.com/c/repo/main/c.txt'],
      },
    ]);
  });
});
