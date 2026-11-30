import type { JsonObject } from '#core/jsonc.ts';
import { count, modelId, object, type ParsedUsageFile, readJsonLines, timestamp } from './files.ts';
import type { UsageRecord } from './report.ts';

import { createHash } from 'node:crypto';

/** Dialect hooks for JSONL session transcripts sharing the assistant-message envelope. */
export interface TranscriptDialect {
  /** Whether a non-assistant entry carries billable usage for this dialect. */
  isAuxiliary: (entry: JsonObject, message: JsonObject) => boolean;
  /** Derive total tokens when the dialect adds custom buckets or prefers reported totals. */
  totalTokens: (usage: JsonObject, sum: number) => number;
  /** Prefer payload-level numeric timestamp over envelope ISO timestamp when both exist. */
  preferMessageTimestamp?: boolean;
  /** Optional session marker detector used when two dialects share one sessions directory. */
  detectSessionMarker?: (entry: JsonObject) => boolean;
  /** Decide whether a file belongs to this dialect when scanning a shared directory. */
  acceptSession?: (sawMarker: boolean) => boolean;
}

/** Read a JSONL session transcript according to the given dialect. */
export async function readTranscript(
  path: string,
  dialect: TranscriptDialect,
  sharedDirectory = false,
): Promise<ParsedUsageFile> {
  const records: UsageRecord[] = [];
  let sawMarker = false;
  await readJsonLines(path, (entry) => {
    if (dialect.detectSessionMarker?.(entry)) sawMarker = true;
    const message = object(entry.message);
    const assistant = entry.type === 'message' && message.role === 'assistant';
    if (!assistant && !dialect.isAuxiliary(entry, message)) return;
    const payload = entry.type === 'message' ? message : entry;
    if (!payload.usage) return;
    const usage = object(payload.usage);
    const input = count(usage.input);
    const output = count(usage.output);
    const cacheRead = count(usage.cacheRead);
    const cacheWrite = count(usage.cacheWrite);
    const total = dialect.totalTokens(usage, input + output + cacheRead + cacheWrite);
    if (!total) return;
    const entryTime = timestamp(entry.timestamp);
    const messageTime = timestamp(payload.timestamp);
    const time =
      dialect.preferMessageTimestamp && Number.isFinite(messageTime)
        ? messageTime
        : Number.isFinite(entryTime)
          ? entryTime
          : messageTime;
    const model = modelId(payload.responseModel) ?? modelId(payload.model);
    const identity =
      typeof entry.id === 'string'
        ? JSON.stringify([entry.id, time])
        : createHash('sha256').update(JSON.stringify(entry)).digest('hex');
    records.push({ time, model, identity, tokens: { input, output, cacheRead, cacheWrite, total } });
  });
  const matched = !sharedDirectory || (dialect.acceptSession?.(sawMarker) ?? true);
  return matched ? { records, matched: true } : { records: [], matched: false };
}
