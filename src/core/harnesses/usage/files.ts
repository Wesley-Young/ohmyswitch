import { isJsonObject, type JsonObject } from '#core/jsonc.ts';
import type { UsageRecord } from './report.ts';
import { databaseRevision, readDatabase } from './sqlite.ts';

import { createReadStream, type Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { StringDecoder } from 'node:string_decoder';

const fileConcurrency = 8;

export const object = (value: unknown): JsonObject => (isJsonObject(value) ? value : {});
export const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
export const modelId = (value: unknown) => (typeof value === 'string' && value.length ? value : null);
export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

/** Parse a positive millisecond timestamp from a finite number or date string; invalid values return NaN. */
export function timestamp(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : NaN;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN;
  }
  return NaN;
}

/** Do not follow directory symlinks or discover a transcript outside the selected root. */
export async function* walkFiles(
  dir: string,
  onError?: (path: string, error: unknown) => void,
): AsyncGenerator<string> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return;
    if (onError) {
      onError(dir, error);
      return;
    }
    throw error;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isFile()) yield path;
    else if (entry.isDirectory()) yield* walkFiles(path, onError);
  }
}

/** A complete corrupt row invalidates the file. A writer's incomplete last line can be retried on the next scan. */
export async function readJsonLines(source: string | AsyncIterable<Buffer>, visit: (row: JsonObject) => void) {
  const chunks = typeof source === 'string' ? createReadStream(source) : source;
  const decoder = new StringDecoder('utf8');
  const fragments: string[] = [];
  for await (const chunk of chunks) {
    const text = decoder.write(chunk);
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      fragments.push(text.slice(start, end));
      const line = fragments.join('');
      fragments.length = 0;
      if (line.trim()) visit(object(JSON.parse(line)));
      start = end + 1;
    }
    if (start < text.length) fragments.push(text.slice(start));
  }
  const tail = fragments.join('') + decoder.end();
  if (tail.trim()) {
    let row: unknown;
    try {
      row = JSON.parse(tail);
    } catch {
      return;
    }
    visit(object(row));
  }
}

export interface ParsedUsageFile {
  records: UsageRecord[];
  /** Whether the file belonged to this reader when sharing a directory with another harness. */
  matched: boolean;
}

export interface CachedUsage {
  revision: string;
  records: UsageRecord[];
  matched?: boolean;
}

/** Cache counters only. A new scan retires files that disappeared and re-parses changed sources in full. */
export class UsageScan {
  readonly cache = new Map<string, CachedUsage>();
  readonly records: UsageRecord[] = [];
  incomplete = false;
  private readonly previous: ReadonlyMap<string, CachedUsage>;
  private readonly onError?: (source: string, error: unknown) => void;

  constructor(previous: ReadonlyMap<string, CachedUsage>, onError?: (source: string, error: unknown) => void) {
    this.previous = previous;
    this.onError = onError;
  }

  /** Mark this scan as incomplete and surface the failure to the caller's logger. */
  fail(source: string, error: unknown) {
    this.incomplete = true;
    this.onError?.(source, error);
  }

  async file(path: string, parse: (path: string) => Promise<UsageRecord[] | ParsedUsageFile>): Promise<boolean> {
    try {
      const info = await stat(path, { bigint: true });
      const revision = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
      const existing = this.previous.get(path);
      let entry: CachedUsage;
      if (existing?.revision === revision) {
        entry = existing;
      } else {
        const parsed = await parse(path);
        entry = Array.isArray(parsed)
          ? { revision, records: parsed }
          : { revision, records: parsed.records, matched: parsed.matched };
      }
      this.cache.set(path, entry);
      for (const record of entry.records) this.records.push(record);
      return entry.matched ?? true;
    } catch (error) {
      if (!missing(error)) this.fail(path, error);
      return false;
    }
  }

  /** Parse many files with bounded concurrency; returns whether at least one matched this reader. */
  async files(
    paths: readonly string[],
    parse: (path: string) => Promise<UsageRecord[] | ParsedUsageFile>,
    concurrency = fileConcurrency,
  ): Promise<boolean> {
    let matched = false;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, paths.length) }, async () => {
      while (cursor < paths.length) {
        const path = paths[cursor++] as string;
        if (await this.file(path, parse)) matched = true;
      }
    });
    await Promise.all(workers);
    return matched;
  }

  /** Read a SQLite database only when its main file or WAL sidecar changed since the previous scan. */
  async database(path: string, read: (db: DatabaseSync) => UsageRecord[]) {
    try {
      const revision = await databaseRevision(path);
      if (!revision) return;
      const existing = this.previous.get(path);
      let entry: CachedUsage;
      if (existing?.revision === revision) {
        entry = existing;
      } else {
        const records = await readDatabase(path, read);
        if (!records) return;
        entry = { revision, records };
      }
      this.cache.set(path, entry);
      for (const record of entry.records) this.records.push(record);
    } catch (error) {
      if (!missing(error)) this.fail(path, error);
    }
  }
}
