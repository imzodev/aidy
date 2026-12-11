import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EvalCheck, EvalTask } from '@aidyagent/shared-types';

const CHECK_TYPES = new Set<EvalCheck['type']>([
  'reply_contains',
  'reply_not_contains',
  'reply_matches',
  'tool_called',
  'tool_not_called',
  'max_tool_calls',
  'max_failures',
  'max_tokens',
  'max_completion_tokens',
]);

function isEvalCheck(value: unknown): value is EvalCheck {
  if (typeof value !== 'object' || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && CHECK_TYPES.has(type as EvalCheck['type']);
}

/** Parse one task file's JSON; throws a readable error naming the file. */
export function parseEvalTask(raw: string, file: string): EvalTask {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `${file}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  const t = data as Partial<EvalTask> | null;
  if (
    !t ||
    typeof t.id !== 'string' ||
    typeof t.prompt !== 'string' ||
    !Array.isArray(t.checks) ||
    !t.checks.every(isEvalCheck)
  ) {
    throw new Error(
      `${file}: a task needs a string id, a string prompt and a checks array of known check types`,
    );
  }
  return {
    id: t.id,
    description: typeof t.description === 'string' ? t.description : '',
    prompt: t.prompt,
    checks: t.checks,
  };
}

/** Load every *.json task in a directory, sorted by id. */
export async function loadEvalTasks(dir: string): Promise<EvalTask[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  const tasks = await Promise.all(
    files.map(async (f) =>
      parseEvalTask(await readFile(join(dir, f), 'utf8'), f),
    ),
  );
  return tasks.sort((a, b) => a.id.localeCompare(b.id));
}
