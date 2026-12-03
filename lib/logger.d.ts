type Level = 'debug' | 'info' | 'warn' | 'error' | 'silent';
export declare function setLogLevel(level: Level): void;
export declare const logger: {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};
export {};