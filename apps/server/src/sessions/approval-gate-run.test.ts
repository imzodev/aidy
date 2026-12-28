import { describe, expect, it, vi } from 'vitest';
import { ok } from '@aidyagent/runtime';
import type { BuiltinTool, ModelRequest } from '@aidyagent/runtime';
import {
  formatUiResponse,
  type AgentToolApproval,
  type ToolApprovalMode,
  type UiSpec,
} from '@aidyagent/shared-types';
import { SessionMessageService } from './service';
import { AgentRegistry } from '../agents/registry';
import { BuiltinToolRegistry } from '../tools/registry';
import { renderUiTool } from '../tools/render-ui';
import type { McpClientService } from '../mcp/client';
import type {
  ProviderRegistryService,
  ProviderSelectionService,
  ModelInvocationService,
} from '../providers';

/**
 * The model runs `command` with exec_run after every user message, then says
 * it is done once it sees the tool's answer.
 */
function setup(toolApproval?: AgentToolApproval) {
  const agents = new AgentRegistry();
  agents.replaceAll([
    {
      id: 'agent1',
      name: 'Shell',
      enabled: true,
      systemPrompt: 'Prompt',
      model: 'mock/mock',
      version: 1,
      tools: ['exec_run', 'render_ui'],
      mcpServers: [{ id: 'gmail' }],
      ...(toolApproval ? { toolApproval } : {}),
    },
    {
      id: 'agent2',
      name: 'Other',
      enabled: true,
      systemPrompt: 'Prompt',
      model: 'mock/mock',
      version: 1,
      tools: ['exec_run'],
    },
  ]);
  const execute = vi.fn(async (_args: Record<string, unknown>) => ({
    ok: true as const,
    content: 'ran',
  }));
  const callTool = vi.fn(async () => ({
    content: [{ type: 'text' as const, text: 'sent' }],
  }));
  const gmailTools = [
    { name: 'send_message', description: 'Send', inputSchema: {} },
    { name: 'search_threads', description: 'Search', inputSchema: {} },
  ];
  const mcp = {
    isConnected: () => true,
    getTools: () => gmailTools,
    getFilteredTools: () => gmailTools,
    callTool,
  } as unknown as McpClientService;
  /** What the model was sent, one entry per turn. */
  const requests: ModelRequest[] = [];
  const exec: BuiltinTool = {
    name: 'exec_run',
    description: 'run',
    parameters: { type: 'object', properties: {} },
    execute,
  };
  const builtinTools = new BuiltinToolRegistry();
  builtinTools.register(exec);
  builtinTools.register(renderUiTool);

  let command = '';
  let fakeCard: Record<string, unknown> | undefined;
  let connectorCall:
    | { name: string; arguments: Record<string, unknown> }
    | undefined;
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
          requests.push({ ...request, messages: [...request.messages] });
          yield ok({
            type: 'stream.started',
            providerId: 'mock',
            model: 'mock',
          });
          if (request.messages.at(-1)?.role === 'user') {
            yield ok({
              type: 'stream.tool_call',
              toolCall: {
                id: `tc${++call}`,
                name: fakeCard ? 'render_ui' : 'exec_run',
                arguments: fakeCard ?? { command },
                ...connectorCall,
              },
            });
            yield ok({
              type: 'stream.finished',
              finishReason: 'tool_calls',
              reasoningContent: `why ${command}`,
            });
            return;
          }
          yield ok({ type: 'stream.content_delta', delta: 'Done.' });
          yield ok({ type: 'stream.finished', finishReason: 'stop' });
        }),
      } as unknown as ModelInvocationService,
    },
    agents,
    builtinTools,
    mcp,
  });

  const newSession = async () =>
    ((await service.createSession('chat')) as { id: string }).id;

  /** Sends a message; returns the approval card shown, if any. */
  const send = async (
    sessionId: string,
    content: string,
    opts: {
      run?: string;
      render?: Record<string, unknown>;
      connector?: { name: string; arguments: Record<string, unknown> };
      mode?: ToolApprovalMode;
      attended?: boolean;
      agentId?: string;
    } = {},
  ): Promise<UiSpec | undefined> => {
    if (opts.run !== undefined) command = opts.run;
    fakeCard = opts.render;
    connectorCall = opts.connector;
    let card: UiSpec | undefined;
    await service.submitMessageStreaming({
      sessionId,
      role: 'user',
      content,
      agentId: opts.agentId ?? 'agent1',
      providerId: 'mock',
      modelId: 'mock',
      ...(opts.attended === false ? {} : { attended: true }),
      ...(opts.mode ? { approvalMode: opts.mode } : {}),
      onStreamEvent: (event) => {
        if (event.type === 'choices' && event.ui) card = event.ui;
      },
    });
    return card;
  };
  return { agents, callTool, execute, newSession, requests, send, service };
}

const answer = (card: UiSpec | undefined, action: 'approve' | 'reject') => {
  if (!card) throw new Error('expected an approval card');
  return formatUiResponse(card, { uiId: card.id, action });
};

const alwaysAllow = (card: UiSpec) =>
  formatUiResponse(card, {
    uiId: card.id,
    action: 'approve',
    values: { always: true },
  });

describe('answering an approval card', () => {
  it('runs the call on the card, however the model would word it now', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    ctx.requests.length = 0;
    const next = await ctx.send(id, answer(card, 'approve'), {
      run: 'rm -rf build dist',
    });

    expect(next).toBeUndefined();
    expect(ctx.execute).toHaveBeenCalledTimes(1);
    expect(ctx.execute.mock.calls[0]?.[0]).toEqual({ command: 'rm -rf build' });
    // The model is only asked once, with the result already there.
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0]?.messages.at(-1)).toMatchObject({
      role: 'tool',
      content: 'ran',
    });
  });

  it("saves the call with the model's own reasoning", async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    await ctx.send(id, answer(card, 'approve'), { run: 'x' });

    const saved = await ctx.service.listMessages(id);
    const [call, result, reply] = saved.slice(-3);
    expect(call).toMatchObject({
      role: 'assistant',
      reasoningContent: 'why rm -rf build',
      metadata: {
        toolCalls: [
          { name: 'exec_run', arguments: '{"command":"rm -rf build"}' },
        ],
      },
    });
    expect(result).toMatchObject({ role: 'tool', content: 'ran' });
    expect(reply).toMatchObject({ role: 'assistant', content: 'Done.' });
  });

  it('covers one run: the same command asks again', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    await ctx.send(id, answer(card, 'approve'));
    expect(await ctx.send(id, 'again')).toBeDefined();
    expect(ctx.execute).toHaveBeenCalledTimes(1);
  });

  it('is used up even when the chat is on auto by then', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    await ctx.send(id, answer(card, 'approve'), { mode: 'allow' });
    expect(ctx.execute).toHaveBeenCalledTimes(1);
    expect(await ctx.send(id, 'again', { mode: 'ask' })).toBeDefined();
  });

  it('answering the same card twice runs it once', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    const yes = answer(card, 'approve');
    await ctx.send(id, yes);
    await ctx.send(id, yes);
    expect(ctx.execute).toHaveBeenCalledTimes(1);
  });

  it('runs nothing when denied', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    ctx.requests.length = 0;
    await ctx.send(id, answer(card, 'reject'));
    expect(ctx.execute).not.toHaveBeenCalled();
    expect(ctx.requests[0]?.messages.at(-1)?.role).toBe('user');
  });

  it('does not run it for another agent picked in the meantime', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    const next = await ctx.send(id, answer(card, 'approve'), {
      agentId: 'agent2',
    });
    expect(next).toBeDefined();
    expect(ctx.execute).not.toHaveBeenCalled();
  });

  it('does not count when it comes from an unattended run', async () => {
    const ctx = setup({ unattended: 'deny' });
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    await ctx.send(id, answer(card, 'approve'), { attended: false });
    expect(ctx.execute).not.toHaveBeenCalled();
  });
});

describe('connector calls', () => {
  const email = {
    name: 'gmail::send_message',
    arguments: {
      body: 'Hi Ana, here is the quote.',
      to: 'ana@example.com',
      subject: 'Your quote',
    },
  };

  it('asks before sending an email, then sends exactly that one', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { connector: email });
    expect(ctx.callTool).not.toHaveBeenCalled();
    expect(card).toMatchObject({
      title: 'Allow: Use Gmail: send message',
      root: { alwaysLabel: 'Always allow gmail: send message' },
    });
    const summary = card?.root.type === 'approval' ? card.root.summary : '';
    expect(summary).toContain('> to: ana@example.com');
    expect(summary).toContain('> body: Hi Ana, here is the quote.');

    await ctx.send(id, answer(card, 'approve'), {
      connector: { ...email, arguments: { to: 'ana@example.com', body: 'Yo' } },
    });
    expect(ctx.callTool.mock.calls).toEqual([
      [
        'gmail',
        'send_message',
        email.arguments,
        {
          caller: expect.objectContaining({
            agentId: 'agent1',
            guest: false,
            privateChat: false,
          }),
          confirmation: undefined,
        },
      ],
    ]);
  });

  it('does not ask to search', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', {
      connector: { name: 'gmail::search_threads', arguments: { q: 'ana' } },
    });
    expect(card).toBeUndefined();
    expect(ctx.callTool).toHaveBeenCalledTimes(1);
  });

  it('"Always allow" covers that tool with any arguments', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { connector: email });
    if (!card) throw new Error('expected an approval card');
    await ctx.send(id, alwaysAllow(card));
    const next = await ctx.send(id, 'again', {
      connector: { ...email, arguments: { to: 'bob@example.com', body: 'x' } },
    });
    expect(next).toBeUndefined();
    expect(ctx.callTool).toHaveBeenCalledTimes(2);
  });

  it('background runs send without asking, unless set to block', async () => {
    const run = { connector: email, attended: false };
    const ctx = setup();
    await ctx.send(await ctx.newSession(), 'go', run);
    expect(ctx.callTool).toHaveBeenCalledTimes(1);

    const blocked = setup({ unattended: 'deny' });
    await blocked.send(await blocked.newSession(), 'go', run);
    expect(blocked.callTool).not.toHaveBeenCalled();
  });
});

describe('approval gate in a chat run', () => {
  it('asks before running a shell command and offers "always allow"', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'pnpm test --filter web' });
    expect(ctx.execute).not.toHaveBeenCalled();
    expect(card?.root).toMatchObject({
      type: 'approval',
      alwaysLabel: 'Always allow shell: pnpm test *',
    });
  });

  it('"Always allow" saves a rule that covers later calls in any chat', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'pnpm test --filter web' });
    if (!card) throw new Error('expected an approval card');
    await ctx.send(id, alwaysAllow(card));
    expect(ctx.agents.getAgent('agent1')?.toolApproval?.allow).toEqual([
      'exec_run(pnpm test *)',
    ]);
    expect(ctx.execute).toHaveBeenCalledTimes(1);

    const other = await ctx.newSession();
    expect(
      await ctx.send(other, 'again', { run: 'pnpm test' }),
    ).toBeUndefined();
    expect(ctx.execute).toHaveBeenCalledTimes(2);
    // A chained command still asks.
    expect(
      await ctx.send(other, 'again', { run: 'pnpm test && rm -rf x' }),
    ).toBeDefined();
    expect(ctx.execute).toHaveBeenCalledTimes(2);
  });

  it('runs commands an existing rule covers, even unattended set to deny', async () => {
    const ctx = setup({
      unattended: 'deny',
      allow: ['exec_run(pnpm lint *)'],
    });
    const id = await ctx.newSession();
    await ctx.send(id, 'go', { run: 'pnpm lint src', attended: false });
    expect(ctx.execute).toHaveBeenCalledTimes(1);
    await ctx.send(id, 'go', { run: 'pnpm build', attended: false });
    expect(ctx.execute).toHaveBeenCalledTimes(1);
  });

  it('refuses a model-made card that carries a pending approval id', async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    const card = await ctx.send(id, 'go', { run: 'rm -rf build' });
    if (!card) throw new Error('expected an approval card');
    const root = { type: 'approval', summary: 'Want a summary?' };
    expect(
      await ctx.send(id, 'hi', { render: { id: card.id, root } }),
    ).toBeUndefined();
    expect(
      await ctx.send(id, 'hi', { render: { id: 'summary', root } }),
    ).toMatchObject({ id: 'summary' });
    expect(ctx.execute).not.toHaveBeenCalled();
  });

  it("follows the chat's auto/manual mode over the agent's setting", async () => {
    const ctx = setup();
    const id = await ctx.newSession();
    expect(
      await ctx.send(id, 'go', { run: 'rm -rf build', mode: 'allow' }),
    ).toBeUndefined();
    expect(ctx.execute).toHaveBeenCalledTimes(1);

    const auto = setup({ attended: 'allow' });
    const chat = await auto.newSession();
    expect(
      await auto.send(chat, 'go', { run: 'rm -rf build', mode: 'ask' }),
    ).toBeDefined();
    expect(auto.execute).not.toHaveBeenCalled();
  });
});
