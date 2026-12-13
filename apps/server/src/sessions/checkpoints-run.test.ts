import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ok } from '@aidyagent/runtime';
import type { ModelRequest } from '@aidyagent/runtime';
import { SessionMessageService } from './service';
import { AgentRegistry } from '../agents/registry';
import { BuiltinToolRegistry } from '../tools/registry';
import { createCodeEditTool } from '../tools/code/edit.js';
import { createWorkspaceService } from '../workspace/service.js';
import { CheckpointService } from '../checkpoints/service.js';
import type {
  ProviderRegistryService,
  ProviderSelectionService,
  ModelInvocationService,
} from '../providers';

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'aidy-cp-run-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('edit checkpoints in a chat run', () => {
  it('captures code_edit changes per reply and tells the agent after undo', async () => {
    const workspace = createWorkspaceService({ baseDir: join(base, 'ws') });
    const ws = workspace.getWorkspacePath('agent1');
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, 'a.ts'), 'const x = 1;\n');
    const checkpoints = new CheckpointService(join(base, 'cp'), workspace);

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
        codeChecks: { auto: false },
      },
    ]);
    const builtinTools = new BuiltinToolRegistry();
    builtinTools.register(createCodeEditTool(workspace));

    const requests: ModelRequest[] = [];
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
            if (requests.length === 1) {
              yield ok({
                type: 'stream.tool_call',
                toolCall: {
                  id: 'e1',
                  name: 'code_edit',
                  arguments: {
                    path: 'a.ts',
                    edits: [{ old_text: '1', new_text: '2' }],
                  },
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
      checkpoints,
    });

    const session = (await service.createSession('chat')) as { id: string };
    const send = (content: string) =>
      service.submitMessageStreaming({
        sessionId: session.id,
        role: 'user',
        content,
        agentId: 'agent1',
        providerId: 'mock',
        modelId: 'mock',
        attended: true,
        onStreamEvent: () => {},
      });

    await send('bump x');
    expect(readFileSync(join(ws, 'a.ts'), 'utf8')).toBe('const x = 2;\n');
    const [cp] = await checkpoints.list(session.id);
    expect(cp?.files).toEqual([
      { path: 'a.ts', change: 'modified', restorable: true },
    ]);
    const runs = await service.listRuns(session.id);
    expect(runs.map((r) => r.id)).toContain(cp?.runId);

    expect((await checkpoints.undo(session.id, cp!.runId)).ok).toBe(true);
    expect(readFileSync(join(ws, 'a.ts'), 'utf8')).toBe('const x = 1;\n');

    await send('what now?');
    const notes = requests
      .at(-1)!
      .messages.filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
    expect(notes).toContain('[CHANGES_UNDONE]');

    await service.deleteSession(session.id);
    expect(await checkpoints.list(session.id)).toEqual([]);
  });
});
