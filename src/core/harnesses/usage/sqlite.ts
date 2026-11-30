import { stat } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';

const busyTimeoutMs = 1_000;

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

async function fileSignature(path: string) {
  try {
    const info = await stat(path, { bigint: true });
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** Revision covering both the main SQLite file and its WAL sidecar, or undefined when the database does not exist. */
export async function databaseRevision(path: string) {
  const main = await fileSignature(path);
  if (!main) return undefined;
  const wal = await fileSignature(`${path}-wal`);
  return wal ? `${main}|${wal}` : main;
}

/** Lazy load SQLite so starting the CLI for unrelated commands never opens a database. */
export async function readDatabase<T>(path: string, read: (db: DatabaseSync) => T): Promise<T | undefined> {
  if (!(await fileSignature(path))) return undefined;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true, timeout: busyTimeoutMs });
  try {
    return read(db);
  } finally {
    db.close();
  }
}
