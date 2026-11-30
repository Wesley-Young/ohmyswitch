import { isDirectory } from '#core/files.ts';
import type { HarnessEnvironment } from '#core/harnesses/types.ts';
import { count, missing, modelId, object, timestamp, type UsageScan, walkFiles } from '#core/harnesses/usage/files.ts';
import type { UsageRecord } from '#core/harnesses/usage/report.ts';
import { readTranscript, type TranscriptDialect } from '#core/harnesses/usage/transcript.ts';

import { readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

const ompDialect: TranscriptDialect = {
  isAuxiliary: (entry) => entry.type === 'model_usage',
  totalTokens: (usage, sum) => {
    const orchestration = object(usage.orchestration);
    return (
      count(usage.totalTokens) ||
      sum + count(orchestration.input) + count(orchestration.output) + count(orchestration.cacheRead)
    );
  },
  preferMessageTimestamp: true,
  detectSessionMarker: (entry) => entry.type === 'title' || Boolean(entry.runtime) || entry.type === 'model_usage',
  acceptSession: (sawMarker) => sawMarker,
};

async function readOmpProfile(sessions: string, profile: string, shared: boolean, scan: UsageScan) {
  const paths: string[] = [];
  for await (const path of walkFiles(sessions, (dir, error) => scan.fail(dir, error))) {
    if (
      !path.endsWith('.jsonl') ||
      relative(sessions, path)
        .split(sep)
        .some((part) => part.startsWith('.omp-gc-compress-'))
    )
      continue;
    paths.push(path);
  }
  const found = await scan.files(paths, (file) => readTranscript(file, ompDialect, shared));
  if (found) return;
  // The native index may retain usage after a transcript is removed. Never add both sources for one profile.
  await scan.database(join(profile, 'stats.db'), (db) => {
    const hasMessages = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='messages'").get();
    if (!hasMessages) return [];
    const records: UsageRecord[] = [];
    for (const row of db
      .prepare(
        'SELECT entry_id,timestamp,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,total_tokens FROM messages',
      )
      .iterate()) {
      records.push({
        time: timestamp(row.timestamp),
        identity: JSON.stringify([row.entry_id, row.timestamp]),
        model: modelId(row.model),
        tokens: {
          input: count(row.input_tokens),
          output: count(row.output_tokens),
          cacheRead: count(row.cache_read_tokens),
          cacheWrite: count(row.cache_write_tokens),
          total: count(row.total_tokens),
        },
      });
    }
    return records;
  });
}

export async function readOmpUsage(
  environment: HarnessEnvironment,
  scan: UsageScan,
  layout: { root: string; main: string; profileName: RegExp },
) {
  const { root, main, profileName } = layout;
  const xdg = environment.env.XDG_DATA_HOME;
  const xdgRoot = xdg && isAbsolute(xdg) && environment.platform !== 'win32' ? join(xdg, 'omp') : undefined;
  const profiles = new Set<string>();
  for (const base of [root, xdgRoot]) {
    if (!base) continue;
    const profilesDir = join(base, 'profiles');
    try {
      for (const entry of await readdir(profilesDir, { withFileTypes: true })) {
        if (entry.isDirectory() && profileName.test(entry.name) && !entry.name.endsWith('.')) profiles.add(entry.name);
      }
    } catch (error) {
      if (!missing(error)) scan.fail(profilesDir, error);
    }
  }
  for (const name of [null, ...[...profiles].sort()]) {
    const profile = name ? join(root, 'profiles', name) : root;
    const agent = name ? join(profile, 'agent') : main;
    const shared = !name && isAbsolute(environment.env.PI_CODING_AGENT_DIR ?? '');
    const xdgProfile = xdgRoot && (name ? join(xdgRoot, 'profiles', name) : xdgRoot);
    const useXdg = agent === join(profile, 'agent') && xdgProfile && (await isDirectory(xdgProfile));
    await readOmpProfile(
      join(useXdg ? xdgProfile : agent, 'sessions'),
      useXdg ? xdgProfile : profile,
      shared && !useXdg,
      scan,
    );
  }
}
