type Level = 'debug' | 'info' | 'warn' | 'error' | 'silent';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

const fromEnv = process.env.CLASH_AGG_LOG as Level | undefined;
let current: Level = fromEnv && fromEnv in ORDER ? fromEnv : 'info';

export function setLogLevel(level: Level): void {
  current = level;
}

function emit(level: Exclude<Level, 'silent'>, args: unknown[]): void {
  if (ORDER[level] < ORDER[current]) return;
  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  fn(`[${level}]`, ...args);
}

export const logger = {
  debug: (...args: unknown[]) => emit('debug', args),
  info: (...args: unknown[]) => emit('info', args),
  warn: (...args: unknown[]) => emit('warn', args),
  error: (...args: unknown[]) => emit('error', args),
};
