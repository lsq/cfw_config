#!/usr/bin/env node
/**
 * Debug-only fetch tracer.
 *
 * Usage:
 *   node --import=./scripts/debug-fetch-log.mjs ...
 *
 * Or let scripts/debug-capture.ps1 set everything up for you.
 *
 * Environment variables:
 *   DEBUG_FETCH_LOG      Append one JSON object per line to this file.
 *   DEBUG_FETCH_SUMMARY  Write a summary JSON file when the process exits.
 *   DEBUG_FETCH_STDERR   Set to 0 to disable mirroring JSONL to stderr.
 *   DEBUG_FETCH_LABEL    Optional label added to every record.
 *
 * The wrapper does not download a response body twice. It counts bytes while
 * the application consumes the body and reports the body completion time.
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const GUARD = Symbol.for('clash-aggregator.debug-fetch-log');

if (!globalThis[GUARD]) {
  globalThis[GUARD] = true;
  install();
}

function install() {
  const originalFetch = globalThis.fetch;
  if (typeof originalFetch !== 'function') {
    writeStderr('[debug-fetch] globalThis.fetch is not available\n');
    return;
  }

  const label = process.env.DEBUG_FETCH_LABEL ?? '';
  const logPath = process.env.DEBUG_FETCH_LOG
    ? resolve(process.env.DEBUG_FETCH_LOG)
    : '';
  const summaryPath = process.env.DEBUG_FETCH_SUMMARY
    ? resolve(process.env.DEBUG_FETCH_SUMMARY)
    : '';
  const mirrorToStderr = process.env.DEBUG_FETCH_STDERR !== '0';
  const startedAtMs = Date.now();
  let sequence = 0;
  let logErrorShown = false;

  const stats = {
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: null,
    durationMs: null,
    label,
    pid: process.pid,
    cwd: process.cwd(),
    total: 0,
    ok: 0,
    failed: 0,
    errors: 0,
    bodyBytes: 0,
    byStatus: {},
    byHost: {},
  };

  ensureParent(logPath);
  ensureParent(summaryPath);

  function writeStderr(text) {
    try {
      process.stderr.write(text);
    } catch {
      // Ignore a closed stderr; debug logging must never break the app.
    }
  }

  function ensureParent(file) {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
    } catch {
      // The actual write will report the directory problem if it matters.
    }
  }

  function emit(record) {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      pid: process.pid,
      label,
      ...record,
    });

    if (mirrorToStderr) writeStderr(`${line}\n`);

    if (logPath) {
      try {
        appendFileSync(logPath, `${line}\n`);
      } catch (error) {
        if (!logErrorShown) {
          logErrorShown = true;
          writeStderr(
            `[debug-fetch] cannot append ${logPath}: ${describeError(error)}\n`
          );
        }
      }
    }
  }

  function elapsed(start) {
    return Math.round(performance.now() - start);
  }

  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  }

  function requestInfo(input, init) {
    let url = '';
    let method = init?.method ?? 'GET';

    if (typeof input === 'string') {
      url = input;
    } else if (input instanceof URL) {
      url = input.href;
    } else if (input && typeof input === 'object') {
      if (typeof input.url === 'string') url = input.url;
      if (!init?.method && typeof input.method === 'string')
        method = input.method;
    }

    return {
      url: String(url || ''),
      method: String(method || 'GET').toUpperCase(),
      host: hostOf(String(url || '')),
    };
  }

  function traceResponse(res, meta) {
    const headersMs = elapsed(meta.start);
    stats.byHost[meta.host] = (stats.byHost[meta.host] ?? 0) + 1;
    stats.byStatus[String(res.status)] =
      (stats.byStatus[String(res.status)] ?? 0) + 1;
    if (res.ok) stats.ok += 1;
    else stats.failed += 1;

    const base = {
      id: meta.id,
      phase: 'headers',
      method: meta.method,
      url: meta.url,
      host: meta.host,
      status: res.status,
      ok: res.ok,
      headersMs,
      responseUrl: res.url || '',
      redirected: res.redirected,
      contentType: res.headers.get('content-type') ?? '',
      contentLength: res.headers.get('content-length') ?? '',
      location: res.headers.get('location') ?? '',
    };

    emit(base);

    if (!res.body) {
      emit({
        ...base,
        phase: 'done',
        bodyBytes: 0,
        totalMs: headersMs,
        empty: true,
      });
      return res;
    }

    let bytes = 0;
    let finished = false;
    let reader;

    const finish = (extra = {}) => {
      if (finished) return;
      finished = true;
      stats.bodyBytes += bytes;
      emit({
        ...base,
        phase: 'done',
        bodyBytes: bytes,
        totalMs: elapsed(meta.start),
        ...extra,
      });
    };

    const counted = new ReadableStream({
      async pull(controller) {
        try {
          reader ??= res.body.getReader();
          const { done, value } = await reader.read();

          if (done) {
            finish();
            controller.close();
            return;
          }

          bytes += value?.byteLength ?? 0;
          controller.enqueue(value);
        } catch (error) {
          finish({ error: describeError(error) });
          try {
            controller.error(error);
          } catch {
            // The consumer may already have canceled the stream.
          }
        }
      },
      cancel(reason) {
        finish({
          canceled: true,
          cancelReason:
            typeof reason === 'string' ? reason : String(reason ?? ''),
        });
        return reader?.cancel(reason);
      },
    });

    let wrapped;
    try {
      wrapped = new Response(counted, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    } catch (error) {
      emit({ ...base, phase: 'wrap-error', error: describeError(error) });
      return res;
    }

    for (const key of ['url', 'redirected', 'type']) {
      try {
        Object.defineProperty(wrapped, key, {
          value: res[key],
          enumerable: true,
          configurable: true,
        });
      } catch {
        // Losing this metadata is harmless for request debugging.
      }
    }

    return wrapped;
  }

  globalThis.fetch = async function debugFetch(input, init) {
    const info = requestInfo(input, init);
    const id = ++sequence;
    stats.total += 1;
    const start = performance.now();

    try {
      const res = await originalFetch(input, init);
      return traceResponse(res, { ...info, id, start });
    } catch (error) {
      stats.errors += 1;
      stats.failed += 1;
      emit({
        id,
        phase: 'error',
        method: info.method,
        url: info.url,
        host: info.host,
        totalMs: elapsed(start),
        error: describeError(error),
      });
      throw error;
    }
  };

  if (summaryPath) {
    process.once('exit', () => {
      stats.finishedAt = new Date().toISOString();
      stats.durationMs = Date.now() - startedAtMs;
      try {
        writeFileSync(summaryPath, `${JSON.stringify(stats, null, 2)}\n`);
      } catch (error) {
        writeStderr(
          `[debug-fetch] cannot write ${summaryPath}: ${describeError(error)}\n`
        );
      }
    });
  }
}

function describeError(error) {
  if (error == null) return String(error);
  if (!(error instanceof Error)) return String(error);

  const parts = [`${error.name || 'Error'}: ${error.message || String(error)}`];
  const cause = error.cause;

  if (cause instanceof Error) {
    parts.push(
      `cause=${cause.name || 'Error'}: ${cause.message || String(cause)}`
    );
    if (cause.code) parts.push(`causeCode=${cause.code}`);

    if (Array.isArray(cause.errors) && cause.errors.length > 0) {
      const children = cause.errors
        .filter((child) => child instanceof Error)
        .map((child) => {
          const suffix = child.code ? ` (${child.code})` : '';
          return `${child.name || 'Error'}: ${child.message || String(child)}${suffix}`;
        });
      if (children.length > 0)
        parts.push(`causeErrors=${children.join(' | ')}`);
    }
  } else if (cause != null) {
    parts.push(`cause=${String(cause)}`);
  }

  if (error.code) parts.push(`code=${error.code}`);
  return parts.join('; ');
}
