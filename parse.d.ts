export function parse(
  raw: string,
  context: {
    axios: unknown;
    yaml: { parse(value: string): unknown; stringify?: (value: unknown) => string };
    notify: unknown;
    console: Console;
  },
  profile: {
    name: string;
    url: string;
    interval?: number | string;
    selected?: unknown;
  }
): Promise<string>;

declare const parseModule: { parse: typeof parse };
export default parseModule;
