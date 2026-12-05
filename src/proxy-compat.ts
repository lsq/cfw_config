import type { ClashProxy } from './types';

/**
 * mihomo 的 http-opts.path / http-opts.headers 要求数组；
 * converter 和部分订阅会输出字符串，直接启动内核会报
 * "http-opts.path is not a slice"。统一在这里规范化。
 */
export function normalizeProxyForClash(proxy: ClashProxy): ClashProxy {
  const raw = proxy['http-opts'];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return proxy;

  const opts = { ...(raw as Record<string, unknown>) };
  if (opts.path !== undefined) {
    const values = Array.isArray(opts.path) ? opts.path : [opts.path];
    const paths = values
      .filter((value) => value != null)
      .map((value) => String(value))
      .filter((value) => value.length > 0);
    opts.path = paths.length > 0 ? paths : ['/'];
  }

  if (
    opts.headers &&
    typeof opts.headers === 'object' &&
    !Array.isArray(opts.headers)
  ) {
    const headers: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(
      opts.headers as Record<string, unknown>
    )) {
      const values = Array.isArray(value) ? value : [value];
      const normalized = values
        .filter((item) => item != null)
        .map((item) => String(item));
      if (normalized.length > 0) headers[key] = normalized;
    }
    opts.headers = headers;
  }

  return { ...proxy, 'http-opts': opts };
}

/** mihomo 启动时会校验这些字段；缺失节点会让整个内核启动失败。 */
const REQUIRED_FIELDS: Record<string, readonly string[]> = {
  ss: ['password'],
  ssr: ['password'],
  trojan: ['password'],
  hysteria2: ['password'],
  anytls: ['password'],
  vmess: ['uuid'],
  vless: ['uuid'],
};

const SS_2022_KEY_BYTES: Record<string, number> = {
  '2022-blake3-aes-128-gcm': 16,
  '2022-blake3-aes-256-gcm': 32,
  '2022-blake3-chacha20-poly1305': 32,
};

const BROWSER_FINGERPRINTS = new Set([
  'chrome',
  'firefox',
  'safari',
  'ios',
  'android',
  'edge',
  '360',
  'qq',
  'random',
  'randomized',
]);

/** 浏览器指纹应放在 client-fingerprint；证书 pin 才放 fingerprint。 */
export function normalizeFingerprint(proxy: ClashProxy): void {
  const value = proxy.fingerprint;
  if (typeof value !== 'string') return;
  if (!BROWSER_FINGERPRINTS.has(value.toLowerCase())) return;
  if (!proxy['client-fingerprint']) {
    proxy['client-fingerprint'] = value.toLowerCase();
  }
  delete proxy.fingerprint;
}

function isValidSs2022Key(cipher: string, password: unknown): boolean {
  const expected = SS_2022_KEY_BYTES[cipher];
  if (!expected) return true;
  if (typeof password !== 'string' || password === '') return false;
  return password.split(':').every((part) => {
    const decoded = Buffer.from(part, 'base64');
    return decoded.length === expected;
  });
}

/** SS2022 的 key 偶尔会被 URL 编码；解码后合法则替换。 */
export function normalizeSs2022Password(proxy: ClashProxy): void {
  if (proxy.type !== 'ss') return;
  const cipher = String(proxy.cipher ?? '');
  if (!SS_2022_KEY_BYTES[cipher] || typeof proxy.password !== 'string') return;
  if (isValidSs2022Key(cipher, proxy.password)) return;
  try {
    const decoded = decodeURIComponent(proxy.password);
    if (decoded !== proxy.password && isValidSs2022Key(cipher, decoded)) {
      proxy.password = decoded;
    }
  } catch {
    // 保持原值，后续校验会丢弃
  }
}

export function proxyValidationErrors(proxy: ClashProxy): string[] {
  const errors: string[] = [];
  const fields = REQUIRED_FIELDS[proxy.type];
  for (const field of fields ?? []) {
    const value = proxy[field];
    if (value === undefined || value === null || value === '') {
      errors.push(field);
    }
  }
  if (
    proxy.type === 'ss' &&
    (proxy.cipher === undefined ||
      proxy.cipher === null ||
      proxy.cipher === '' ||
      proxy.cipher === 'auto')
  ) {
    errors.push('cipher(auto)');
  }
  if (
    proxy.type === 'ss' &&
    SS_2022_KEY_BYTES[String(proxy.cipher ?? '')] &&
    !isValidSs2022Key(String(proxy.cipher), proxy.password)
  ) {
    errors.push('password(ss2022-key)');
  }
  if (
    (proxy.type === 'hysteria' || proxy.type === 'hysteria2') &&
    proxy.obfs !== undefined &&
    proxy.obfs !== null &&
    proxy.obfs !== '' &&
    (proxy['obfs-password'] === undefined ||
      proxy['obfs-password'] === null ||
      proxy['obfs-password'] === '')
  ) {
    errors.push('obfs-password');
  }
  return errors;
}

/**
 * 解析器和 converter 共用的入口：补默认值、迁移指纹、解码 SS2022 key，
 * 再校验并规范化。errors 非空时调用方应丢弃该节点。
 */
export function prepareProxyForClash(proxy: ClashProxy): {
  proxy: ClashProxy;
  errors: string[];
} {
  const next = { ...proxy };
  if (next.type === 'vmess' && next.alterId == null) next.alterId = 0;
  normalizeFingerprint(next);
  normalizeSs2022Password(next);
  const errors = proxyValidationErrors(next);
  return { proxy: errors.length > 0 ? next : normalizeProxyForClash(next), errors };
}
