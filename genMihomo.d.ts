export function genClashCfg(
  options?: Record<string, unknown>
): Promise<string>;

export function methodOne(
  config: Record<string, unknown>,
  context?: Record<string, unknown>
): Promise<string>;

export function methodTwo(
  config: Record<string, unknown>,
  mihomoCfg: string,
  context?: Record<string, unknown>
): Promise<string>;

export function checkDuplicateProxies(proxies: unknown[]): unknown;
export function base64Decode(value: string): string;
export function linkToConfig(content: string): unknown[];
