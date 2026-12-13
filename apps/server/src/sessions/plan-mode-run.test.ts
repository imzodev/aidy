import { describe, expect, it, vi } from 'vitest';
import { ok } from '@aidyagent/runtime';
import type { BuiltinTool, ModelRequest } from '@aidyagent/runtime';
import {
  buildPlanSpec,
  formatUiResponse,
  type ProposedPlan,
} from '@aidyagent/shared-types';
import { SessionMessageService } from './service';
import { AgentRegistry } from '../agents/registry';
import { BuiltinToolRegistry } from '../tools/registry';
import { createPlanTools } from '../tools/plan/index.js';
import { PLAN_MODE_REFUSAL } from './plan-mode.js';
import type {
  ProviderRegistryService,
  ProviderSelectionService,
  ModelInvocationService,
} from '../providers';

const plain = (name: string): BuiltinTool => ({
  name,
  description: name,
  parameters: { type: 'object', properties: {} },
  execute: vi.fn(async () => ({ ok: true as const, content: `${name} ran` })),
});

/** The model asks for `toolCall` once (when given), then answers. */
function setup(toolCall?: {
  name: string;
  arguments: Record<string, unknown>;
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
      tools: ['code_read', 'code_edit'],
    },
  ]);
  const requests: ModelRequest[] = [];
  const builtinTools = new BuiltinToolRegistry();
  const codeEdit = plain('code_edit');
  builtinTools.register(plain('code_read'));
  builtinTools.register(codeEdit);
  const tasks = {
    createTask: vi.fn(async () => ({ ok: true, data: { id: 'task-1' } })),
    setWorkflowGraph: vi.fn(async () => ({ ok: true, data: {} })),
    executeTask: vi.fn(async () => ({
      ok: true,
      data: { sessionId: 'x', runId: 'y' },
    })),
    deleteTask: vi.fn(),
  };
  let asked = false;
  const service: SessionMessageService = new SessionMessageService({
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
          if (toolCall && !asked) {
            asked = true;
            yield ok({
              type: 'stream.tool_call',
              toolCall: { id: 'tc1', ...toolCall },
            });
            yield ok({ type: 'stream.finished', finishReason: 'tool_calls' });
            return;
          }
          yield ok({ type: 'stream.content_delta', delta: 'ok' });
          yield ok({ type: 'stream.finished', finishReason: 'stop' });
        }),
      } as unknown as ModelInvocationService,
    },
    agents,
    builtinTools,
    getTaskService: () =>
      tasks as unknown as import('../tasks/service').TaskService,
  });
  for (const tool of createPlanTools(() => service.plans)) {
    builtinTools.register(tool);
  }

  const send = async (
    sessionId: string,
    content: string,
    extra: { planMode?: boolean; attended?: boolean } = {},
  ) =>
    service.submitMessageStreaming({
      sessionId,
      role: 'user',
      content,
      agentId: 'agent1',
      providerId: 'mock',
      modelId: 'mock',
      attended: extra.attended ?? true,
      ...(extra.planMode ? { planMode: true } : {}),
      onStreamEvent: () => {},
    });
  const newSession = async () =>
    ((await service.createSession('chat')) as { id: string }).id;
  const toolNames = (i: number) =>
    (requests[i]?.tools ?? []).map((t) => t.name).sort();
  const systemText = (i: number) =>
    (requests[i]?.messages ?? [])
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');
  return {
    service,
    send,
    newSession,
    toolNames,
    systemText,
    requests,
    tasks,
    codeEdit,
  };
}

const plan: ProposedPlan = {
  id: 'p1',
  title: 'Add a flag',
  summary: 'Read, then edit.',
  steps: [
    { key: 'read', title: 'Read', dependsOn: [], status: 'pending' },
    { key: 'edit', title: 'Edit', dependsOn: ['read'], status: 'pending' },
  ],
  state: 'proposed',
};

const answer = (choice: string, comment?: string) => {
  const spec = buildPlanSpec(plan);
  return formatUiResponse(spec, {
    uiId: spec.id,
    action: 'submit',
    values: { choice },
    ...(comment ? { comment } : {}),
  });
};

describe('plan mode in a chat run', () => {
  it('offers only read-only tools plus plan_propose while planning', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    await ctx.send(id, 'add a flag', { planMode: true });
    expect(ctx.toolNames(0)).toContain('plan_propose');
    expect(ctx.toolNames(0)).toContain('code_read');
    expect(ctx.toolNames(0)).not.toContain('code_edit');
    expect(ctx.systemText(0)).toContain('[PLAN_MODE]');
  });

  it('ignores plan mode when nobody is watching', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    await ctx.send(id, 'add a flag', { planMode: true, attended: false });
    expect(ctx.toolNames(0)).toContain('code_edit');
    expect(ctx.toolNames(0)).not.toContain('plan_propose');
  });

  it('refuses a write tool the model names anyway', async () => {
    const ctx = setup({ name: 'code_edit', arguments: {} });
    const id = await ctx.newSession();
    await ctx.send(id, 'add a flag', { planMode: true });
    expect(ctx.codeEdit.execute).not.toHaveBeenCalled();
    const toolMsg = ctx.requests[1]?.messages.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain(PLAN_MODE_REFUSAL);
  });

  it('shows the plan card and keeps the plan', async () => {
    const ctx = setup({
      name: 'plan_propose',
      arguments: {
        title: 'Add a flag',
        summary: 'Read, then edit.',
        steps: [
          { key: 'read', title: 'Read' },
          { key: 'edit', title: 'Edit', dependsOn: ['read'] },
        ],
      },
    });
    const id = await ctx.newSession();
    await ctx.send(id, 'add a flag', { planMode: true });
    expect(ctx.service.plans.get(id)?.state).toBe('proposed');
    const rows = await ctx.service.listMessages(id);
    const card = rows.find((r) => r.role === 'tool');
    expect(card?.content).toContain('"plan"');
  });

  it('"Run here" starts the plan in the chat with plan_update_step', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    ctx.service.plans.set(id, plan);
    await ctx.send(id, answer('run_here'), { planMode: true });
    expect(ctx.service.plans.get(id)?.state).toBe('running_here');
    expect(ctx.toolNames(0)).toContain('plan_update_step');
    expect(ctx.toolNames(0)).toContain('code_edit');
    expect(ctx.systemText(0)).toContain('[APPROVED_PLAN]');
  });

  it('"Run as a task" builds and starts a task from the plan', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    ctx.service.plans.set(id, plan);
    await ctx.send(id, answer('run_as_task'));
    expect(ctx.tasks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Add a flag', skipAutoPlan: true }),
    );
    expect(ctx.tasks.setWorkflowGraph).toHaveBeenCalledWith(
      'task-1',
      expect.objectContaining({ edges: [{ from: 'read', to: 'edit' }] }),
    );
    expect(ctx.tasks.executeTask).toHaveBeenCalledWith('task-1');
    expect(ctx.service.plans.get(id)).toMatchObject({
      state: 'running_as_task',
      taskId: 'task-1',
    });
    expect(ctx.systemText(0)).toContain('[PLAN_SENT_TO_TASK]');
  });

  it('"Keep planning" stays in plan mode', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    ctx.service.plans.set(id, plan);
    await ctx.send(id, answer('revise', 'also docs'));
    expect(ctx.service.plans.get(id)?.state).toBe('proposed');
    expect(ctx.toolNames(0)).toContain('plan_propose');
    expect(ctx.toolNames(0)).not.toContain('code_edit');
  });

  it('an unattended message cannot approve a plan', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    ctx.service.plans.set(id, plan);
    await ctx.send(id, answer('run_as_task'), { attended: false });
    expect(ctx.tasks.createTask).not.toHaveBeenCalled();
    expect(ctx.service.plans.get(id)?.state).toBe('proposed');
  });
});
