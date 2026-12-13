import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ok } from '@aidyagent/runtime';
import type { BuiltinTool, ModelRequest } from '@aidyagent/runtime';
import type {
  AgentCodeChecks,
  AgentToolApproval,
} from '@aidyagent/shared-types';
import { SessionMessageService } from './service';
import { AgentRegistry } from '../agents/registry';
import { BuiltinToolRegistry } from '../tools/registry';
import { CodeCheckService } from '../code-checks/service.js';
import { createCodeCheckTool } from '../tools/code/check.js';
import type { ExecService } from '../exec/service.js';
import type { WorkspaceService } from '../workspace/service.js';
import type {
  ProviderRegistryService,
  ProviderSelectionService,
  ModelInvocationService,
} from '../providers';

let ws: string;
beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), 'aidy-autocheck-'));
  writeFileSync(
    join(ws, 'package.json'),
    JSON.stringify({ scripts: { typecheck: 'tsc' } }),
  );
});
afterEach(() => rmSync(ws, { recursive: true, force: true }));

const lastSystem = (req: ModelRequest) =>
  [...req.messages].reverse().find((m) => m.role === 'system')?.content ?? '';

/**
 * The model edits a file on its first turn and again after each failed
 * check, otherwise it says it is done. Checks fail `failures` times.
 */
function setup(opts: {
  failures?: number;
  edits?: boolean;
  toolApproval?: AgentToolApproval;
  codeChecks?: AgentCodeChecks;
  attended?: boolean;
}) {
  const agents = new AgentRegistry();
  agents.replaceAll([
    {
      id: 'agent1',
      name: 'Coder',
      enabled: true,
      systemPrompt: 'Prompt',
      model: 'mock/mock',
      version: 1,
      tools: ['code_edit'],
      ...(opts.toolApproval ? { toolApproval: opts.toolApproval } : {}),
      ...(opts.codeChecks ? { codeChecks: opts.codeChecks } : {}),
    },
  ]);
  let failuresLeft = opts.failures ?? 0;
  const exec = {
    run: vi.fn(async () => {
      const fail = failuresLeft > 0;
      if (fail) failuresLeft--;
      return {
        stdout: fail ? 'src/a.ts:1:1 error TS2322: bad type' : '',
        stderr: '',
        exitCode: fail ? 2 : 0,
        timedOut: false,
      };
    }),
  } as unknown as ExecService;
  const workspace = {
    getWorkspacePath: () => ws,
    ensureWorkspace: async () => {},
  } as unknown as WorkspaceService;
  const checks = new CodeCheckService(
    exec,
    workspace,
    (id) => agents.getAgent(id)?.codeChecks,
  );
  const builtinTools = new BuiltinToolRegistry();
  const edit: BuiltinTool = {
    name: 'code_edit',
    description: 'edit',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ ok: true, content: 'Edited src/a.ts' }),
  };
  builtinTools.register(edit);
  builtinTools.register(createCodeCheckTool(checks));

  const requests: ModelRequest[] = [];
  let call = 0;
  const service = new SessionMessageService({
    providers: {
      registry: {
        getDefault: vi.fn(),
        getEntry: vi.fn(),
      } as unknown as ProviderRegistryService,
      selection: {} as unknown as ProviderSelectionService,
      invocation: {
        invoke: vi.fn(),
        invokeStream: vi.fn(async function* (request: ModelRequest) {
          requests.push(request);
          yield ok({
            type: 'stream.started',
            providerId: 'mock',
            model: 'mock',
          });
          const editNow =
            (opts.edits ?? true) &&
            (requests.length === 1 ||
              lastSystem(request).includes('[CHECKS_FAILED]')) &&
            request.messages.at(-1)?.role !== 'tool';
          if (editNow) {
            yield ok({
              type: 'stream.tool_call',
              toolCall: {
                id: `e${++call}`,
                name: 'code_edit',
                arguments: { path: 'src/a.ts', edits: [call] },
              },
            });
            yield ok({ type: 'stream.finished', finishReason: 'tool_calls' });
            return;
          }
          yield ok({ type: 'stream.content_delta', delta: 'Done.' });
          yield ok({ type: 'stream.finished', finishReason: 'stop' });
        }),
      } as unknown as ModelInvocationService,
    },
    agents,
    builtinTools,
    codeChecks: checks,
  });

  const send = async () => {
    const session = (await service.createSession('chat')) as { id: string };
    const result = await service.submitMessageStreaming({
      sessionId: session.id,
      role: 'user',
      content: 'fix the bug',
      agentId: 'agent1',
      providerId: 'mock',
      modelId: 'mock',
      ...(opts.attended === false ? {} : { attended: true }),
      onStreamEvent: () => {},
    });
    return { result, sessionId: session.id };
  };
  return { send, exec, requests, service };
}

const systemNotes = (requests: ModelRequest[]) =>
  requests
    .flatMap((r) =>
      r.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .filter((c) => c.startsWith('[CHECKS')),
    )
    .filter((c, i, all) => all.indexOf(c) === i);

describe('automatic code check before finishing', () => {
  it('checks the change and finishes when it passes', async () => {
    const ctx = setup({ toolApproval: { attended: 'allow' } });
    const { result } = await ctx.send();
    expect(ctx.exec.run).toHaveBeenCalledTimes(1);
    expect(ctx.exec.run).toHaveBeenCalledWith(
      'npm run typecheck',
      expect.any(String),
      expect.anything(),
    );
    expect(result.ok && result.assistantMessage.content).toBe('Done.');
    expect(systemNotes(ctx.requests)).toEqual([]);
  });

  it('hands failures back, at most twice', async () => {
    const ctx = setup({ failures: 5, toolApproval: { attended: 'allow' } });
    const { result, sessionId } = await ctx.send();
    expect(ctx.exec.run).toHaveBeenCalledTimes(2);
    const last = ctx.requests.at(-1)!;
    expect(lastSystem(last)).toContain('This was the last automatic check');
    expect(result.ok).toBe(true);
    const rows = await ctx.service.listMessages(sessionId);
    const report = rows.find(
      (r) => r.role === 'tool' && r.content.includes('✗ typecheck'),
    );
    expect(report?.content).toContain('src/a.ts:1:1 error TS2322: bad type');
  });

  it('does nothing when no code changed', async () => {
    const ctx = setup({ edits: false, toolApproval: { attended: 'allow' } });
    await ctx.send();
    expect(ctx.exec.run).not.toHaveBeenCalled();
    expect(ctx.requests).toHaveLength(1);
  });

  it('asks the agent to call code_check when the commands need approval', async () => {
    const ctx = setup({});
    await ctx.send();
    expect(ctx.exec.run).not.toHaveBeenCalled();
    expect(systemNotes(ctx.requests)).toEqual([
      expect.stringContaining('[CHECKS_NEEDED]'),
    ]);
    const tools = (ctx.requests[0]?.tools ?? []).map((t) => t.name);
    expect(tools).toContain('code_check');
  });

  it('leaves unattended runs set to deny alone', async () => {
    const ctx = setup({
      attended: false,
      toolApproval: { unattended: 'deny' },
    });
    await ctx.send();
    expect(ctx.exec.run).not.toHaveBeenCalled();
    expect(systemNotes(ctx.requests)).toEqual([]);
  });

  it('can be switched off per agent', async () => {
    const ctx = setup({
      toolApproval: { attended: 'allow' },
      codeChecks: { auto: false },
    });
    await ctx.send();
    expect(ctx.exec.run).not.toHaveBeenCalled();
  });
});
