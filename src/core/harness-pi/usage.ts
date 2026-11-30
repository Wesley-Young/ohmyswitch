import { readTextIfExists } from '#core/files.ts';
import type { HarnessEnvironment } from '#core/harnesses/types.ts';
import { count, object, type UsageScan, walkFiles } from '#core/harnesses/usage/files.ts';
import { readTranscript, type TranscriptDialect } from '#core/harnesses/usage/transcript.ts';
import { parseJsonc } from '#core/jsonc.ts';
import { resolveDirOverride } from '#core/paths.ts';

import { isAbsolute, join } from 'node:path';

const piDialect: TranscriptDialect = {
  isAuxiliary: (entry, message) =>
    entry.type === 'compaction' ||
    entry.type === 'branch_summary' ||
    (entry.type === 'message' && message.role === 'toolResult'),
  totalTokens: (usage, sum) => sum || count(usage.totalTokens),
  detectSessionMarker: (entry) => entry.type === 'title' || Boolean(entry.runtime) || entry.type === 'model_usage',
  acceptSession: (sawMarker) => !sawMarker,
};

export async function readPiUsage(agent: string, { home, env }: HarnessEnvironment, scan: UsageScan) {
  let configured: unknown = env.PI_CODING_AGENT_SESSION_DIR;
  if (!configured) {
    const settingsPath = join(agent, 'settings.json');
    try {
      const settings = await readTextIfExists(settingsPath);
      configured = object(parseJsonc(settings ?? '{}')).sessionDir;
    } catch (error) {
      scan.fail(settingsPath, error);
    }
  }
  const root =
    resolveDirOverride(home, typeof configured === 'string' ? configured : undefined) ?? join(agent, 'sessions');
  const shared = isAbsolute(env.PI_CODING_AGENT_DIR ?? '') && root === join(agent, 'sessions');
  const paths: string[] = [];
  for await (const path of walkFiles(root, (dir, error) => scan.fail(dir, error))) {
    if (path.endsWith('.jsonl')) paths.push(path);
  }
  await scan.files(paths, (file) => readTranscript(file, piDialect, shared));
}
