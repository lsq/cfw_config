export interface ComparisonOutcome {
  fp: string;
  ok: boolean;
  latency?: number;
  error?: string;
  skipped?: boolean;
  type?: string;
  name?: string;
}

export interface ComparisonExample {
  fp: string;
  type: string | null;
  name: string | null;
  referenceLatency: number | null;
  armError: string | null;
}

export interface ComparisonResult {
  bothOk: number;
  bothFail: number;
  refOnlyOk: number;
  armOnlyOk: number;
  missing: number;
  comparable: number;
  falseNegativeRate: number | null;
  examples: ComparisonExample[];
}

export function stratifiedSample<T extends { type?: string; name?: string }>(
  proxies: readonly T[],
  total: number,
  seed?: number
): T[];

export function summarizeOutcomes(outcomes: readonly ComparisonOutcome[]): {
  total: number;
  ok: number;
  failed: number;
  skipped: number;
  latency: {
    count: number;
    median: number | null;
    p95: number | null;
    average: number | null;
  };
};

export function compareOutcomes(
  reference: readonly ComparisonOutcome[],
  arm: readonly ComparisonOutcome[]
): ComparisonResult;
