/**
 * Eval Run Command Handler
 *
 * Implements `aidy eval run`. For each task it opens an ephemeral session,
 * sends the prompt through the normal message path, reads the run trace, and
 * scores the reply and trace against the task's checks.
 */

import { resolve } from 'node:path';
import * as p from '@clack/prompts';
import { scoreEvalTask } from '@aidyagent/shared-types';
import type {
  EvalReport,
  EvalTask,
  EvalTaskResult,
  RunTrace,
} from '@aidyagent/shared-types';
import { readAdminToken } from '../../lib/admin-token.js';
import { resolveCLIConfig } from '../../lib/config.js';
import { loadEvalTasks } from '../../lib/eval-tasks.js';
import type { CommandResult } from '../../types.js';

const HELP = `Usage: aidy eval run [options]

Run eval tasks against the running server and score them.

Options:
  --dir <path>        Task directory (default: ./evals/tasks)
  --task <id>         Run only this task (repeatable)
  --agent <id>        Agent to run the tasks as
  --provider <id>     Provider id (use with --model)
  --model <id>        Model id
  --json              Print the report as JSON

Examples:
  pnpm aidy eval run
  pnpm aidy eval run --agent coder --provider anthropic --model claude-sonnet-5-5

Exit Codes:
  0  Every task passed
  1  A task failed, or the server is unreachable / not authenticated
  2  Bad arguments`;

type EvalRunArgs = {
  dir: string;
  taskIds: string[];
  agentId?: string;
  providerId?: string;
  modelId?: string;
  json: boolean;
};

function parseArgs(args: string[]): EvalRunArgs | string {
  const out: EvalRunArgs = {
    dir: resolve(process.cwd(), 'evals', 'tasks'),
    taskIds: [],
    json: false,
  };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json') {
      out.json = true;
      continue;
    }
    const value = args[i + 1];
    if (value === undefined) return `Missing value for ${flag}`;
    i++;
    if (flag === '--dir') out.dir = resolve(process.cwd(), value);
    else if (flag === '--task') out.taskIds.push(value);
    else if (flag === '--agent') out.agentId = value;
    else if (flag === '--provider') out.providerId = value;
    else if (flag === '--model') out.modelId = value;
    else return `Unknown option ${flag}`;
  }
  return out;
}

type RunDeps = {
  httpUrl: string;
  headers: Record<string, string>;
};

async function runTask(
  task: EvalTask,
  opts: EvalRunArgs,
  deps: RunDeps,
): Promise<EvalTaskResult> {
  const started = Date.now();
  const failed = (error: string): EvalTaskResult => ({
    taskId: task.id,
    passed: false,
    score: 0,
    checks: [],
    durationMs: Date.now() - started,
    tokens: 0,
    toolCalls: 0,
    error,
  });

  const created = await fetch(`${deps.httpUrl}/sessions`, {
    method: 'POST',
    headers: deps.headers,
    body: JSON.stringify({ title: `eval: ${task.id}`, ephemeral: true }),
  });
  if (!created.ok) return failed(`create session: HTTP ${created.status}`);
  const session = (await created.json()) as { id: string };

  try {
    const sent = await fetch(
      `${deps.httpUrl}/sessions/${session.id}/messages`,
      {
        method: 'POST',
        headers: deps.headers,
        body: JSON.stringify({
          role: 'user',
          content: task.prompt,
          ...(opts.agentId && { agentId: opts.agentId }),
          ...(opts.providerId && { providerId: opts.providerId }),
          ...(opts.modelId && { modelId: opts.modelId }),
        }),
      },
    );
    const body = (await sent.json()) as {
      ok: boolean;
      assistantMessage?: { content: string };
      run?: { id: string };
      error?: { code: string; message: string };
    };
    if (!body.ok || !body.run) {
      return failed(body.error?.message ?? `send message: HTTP ${sent.status}`);
    }

    const traceRes = await fetch(`${deps.httpUrl}/runs/${body.run.id}/trace`, {
      headers: deps.headers,
    });
    if (!traceRes.ok) return failed(`read trace: HTTP ${traceRes.status}`);
    const trace = (await traceRes.json()) as RunTrace;

    return scoreEvalTask(
      task,
      { reply: body.assistantMessage?.content ?? '', trace },
      Date.now() - started,
    );
  } finally {
    await fetch(`${deps.httpUrl}/sessions/${session.id}`, {
      method: 'DELETE',
      headers: deps.headers,
    }).catch(() => undefined);
  }
}

function formatReport(report: EvalReport): string {
  const lines = report.results.map((r) => {
    const mark = r.passed ? 'PASS' : 'FAIL';
    const head = `${mark}  ${r.taskId}  (${r.durationMs} ms, ${r.tokens} tokens, ${r.toolCalls} tool calls)`;
    if (r.error) return `${head}\n      error: ${r.error}`;
    const bad = r.checks
      .filter((c) => !c.passed)
      .map((c) => `      x ${c.detail}`);
    return [head, ...bad].join('\n');
  });
  lines.push('', `${report.passed}/${report.total} tasks passed`);
  return lines.join('\n');
}

export async function evalRunHandler(args: string[]): Promise<CommandResult> {
  if (args.includes('-h') || args.includes('--help')) {
    p.note(HELP, 'eval run');
    return { exitCode: 0 };
  }

  const parsed = parseArgs(args);
  if (typeof parsed === 'string') {
    p.log.error(`${parsed}\n\n${HELP}`);
    return { exitCode: 2, error: parsed };
  }

  let tasks: EvalTask[];
  try {
    tasks = await loadEvalTasks(parsed.dir);
  } catch (err) {
    const msg = `Cannot load tasks from ${parsed.dir}: ${err instanceof Error ? err.message : String(err)}`;
    p.log.error(msg);
    return { exitCode: 2, error: msg };
  }
  if (parsed.taskIds.length > 0) {
    tasks = tasks.filter((t) => parsed.taskIds.includes(t.id));
  }
  if (tasks.length === 0) {
    const msg = 'No eval tasks to run.';
    p.log.error(msg);
    return { exitCode: 2, error: msg };
  }

  const config = resolveCLIConfig();
  const token = await readAdminToken(config.tokenPath);
  if (!token.ok) {
    p.log.error(token.error);
    return { exitCode: 1, error: token.error };
  }
  const deps: RunDeps = {
    httpUrl: `${config.httpUrl}/api`,
    headers: {
      Authorization: `Bearer ${token.token}`,
      'Content-Type': 'application/json',
    },
  };

  const startedAt = new Date().toISOString();
  const results: EvalTaskResult[] = [];
  for (const task of tasks) {
    if (!parsed.json) p.log.step(`Running ${task.id}…`);
    try {
      results.push(await runTask(task, parsed, deps));
    } catch (err) {
      const msg = `Cannot reach server at ${config.httpUrl}.\n${err instanceof Error ? err.message : String(err)}`;
      p.log.error(msg);
      return { exitCode: 1, error: msg };
    }
  }

  const passed = results.filter((r) => r.passed).length;
  const report: EvalReport = {
    startedAt,
    ...(parsed.agentId && { agentId: parsed.agentId }),
    ...(parsed.modelId && { model: parsed.modelId }),
    results,
    passed,
    total: results.length,
  };

  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    p.note(formatReport(report), 'Eval results');
  }
  return { exitCode: passed === results.length ? 0 : 1, data: report };
}
