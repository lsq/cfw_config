import type { Provider } from '../config/schema';
import { resolveSource } from '../utils/github';

export function sanitizeFileName(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
}

/** URL 路径最后一段（取自还原后的原始 URL，去掉 query/hash）；以 `/` 结尾或没有路径则返回 null。 */
export function remoteFileName(url: string): string | null {
  const restored = resolveSource(url).url;
  let u: URL;
  try {
    u = new URL(restored);
  } catch {
    return null;
  }
  if (u.pathname.endsWith('/')) return null;
  const last = u.pathname.split('/').filter(Boolean).pop();
  if (!last) return null;
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    /* 保持原样 */
  }
  const clean = sanitizeFileName(decoded).trim();
  return clean || null;
}

/** `a.yaml` + 1 → `a.1.yaml`；无扩展名 → `a.1` */
export function withSuffix(file: string, n: number): string {
  const idx = file.lastIndexOf('.');
  return idx <= 0 ? `${file}.${n}` : `${file.slice(0, idx)}.${n}${file.slice(idx)}`;
}

export interface DownloadPlanItem {
  provider: string;
  type: Provider['type'];
  /** config 里写的原始 URL */
  url: string;
  fileName: string;
}

/**
 * 为所有 provider 的所有 url 生成确定的文件名：`{name}_{远程文件名}`。
 * 纯函数、不依赖网络，下载阶段和去重阶段都用它，因此不需要靠文件名前缀去匹配文件。
 * - 全局范围内重名（忽略大小写）追加序号：`fanpx_clash-meta.1.yaml`
 * - 没有远程文件名：`{name}_{该 provider 内 url 序号，从 1 起}.txt`
 */
export function planDownloads(providers: readonly Provider[]): DownloadPlanItem[] {
  const used = new Set<string>();
  const plan: DownloadPlanItem[] = [];

  for (const p of providers) {
    p.url.forEach((url, i) => {
      const remote = remoteFileName(url);
      const base = sanitizeFileName(`${p.name}_${remote ?? `${i + 1}.txt`}`);
      let fileName = base;
      for (let n = 1; used.has(fileName.toLowerCase()); n++) fileName = withSuffix(base, n);
      used.add(fileName.toLowerCase());
      plan.push({ provider: p.name, type: p.type, url, fileName });
    });
  }
  return plan;
}
