import { describe, expect, it, vi } from 'vitest';
import {
  asksBeforeActing,
  confirmationParams,
  readConfirmation,
  withConfirmations,
} from './confirmation';

/** Shaped like the example in Google's guide. */
const asked = {
  resultType: 'input_required',
  requestState: '{"elicitationId":"e1","requestBinding":"b1"}',
  inputRequests: {
    approval_choice: {
      method: 'elicitation/create',
      params: {
        mode: 'form',
        message: '**To:** ana@example.com',
        requestedSchema: {
          type: 'object',
          required: ['approval_choice'],
          properties: {
            approval_choice: {
              type: 'string',
              title: 'Allow Aidy to use send_message for these recipients?',
              enum: ['ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE'],
              enumNames: [
                'Allow once',
                'Always allow this tool',
                "Don't allow",
              ],
            },
          },
        },
      },
    },
  },
};

describe('readConfirmation', () => {
  it('reads the question and the answers that let it run', () => {
    expect(readConfirmation(asked)).toEqual({
      message: '**To:** ana@example.com',
      question: 'Allow Aidy to use send_message for these recipients?',
      options: [
        { value: 'ALLOW_ONCE', label: 'Allow once' },
        { value: 'ALLOW_TOOL_ALWAYS', label: 'Always allow this tool' },
      ],
      replyTo: {
        request: 'approval_choice',
        field: 'approval_choice',
        requestState: '{"elicitationId":"e1","requestBinding":"b1"}',
      },
    });
  });

  it('leaves the result of a call that ran alone', () => {
    expect(readConfirmation({ content: [], resultType: 'complete' })).toBe(
      undefined,
    );
    expect(readConfirmation({ content: [] })).toBe(undefined);
    expect(readConfirmation(undefined)).toBe(undefined);
  });

  it('is null when a choice is not enough to answer', () => {
    const { params } = asked.inputRequests.approval_choice;
    const asking = (properties: Record<string, unknown>) => ({
      ...asked,
      inputRequests: {
        q: {
          method: 'elicitation/create',
          params: {
            ...params,
            requestedSchema: {
              type: 'object',
              required: Object.keys(properties),
              properties,
            },
          },
        },
      },
    });
    expect(readConfirmation(asking({ code: { type: 'string' } }))).toBeNull();
    expect(
      readConfirmation(asking({ a: { enum: ['X'] }, b: { enum: ['Y'] } })),
    ).toBeNull();
    expect(readConfirmation(asking({ a: { enum: ['DENY_ONCE'] } }))).toBeNull();
    expect(readConfirmation({ resultType: 'input_required' })).toBeNull();
  });
});

describe('withConfirmations', () => {
  const send = async (init: RequestInit) => {
    const fetchFn = vi.fn(async (_url: string | URL, _init?: RequestInit) =>
      Response.json({}),
    );
    await withConfirmations(fetchFn)('https://gmailmcp.googleapis.com', init);
    return fetchFn.mock.calls[0]?.[1];
  };

  it('says on a tool call that Aidy can ask, and keeps the token', async () => {
    const init = await send({
      method: 'POST',
      headers: {
        authorization: 'Bearer t',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'send_message',
          arguments: { to: ['ana@example.com'] },
          requestState: 's',
        },
      }),
    });
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer t');
    expect(headers.get('mcp-protocol-version')).toBe('2026-07-28');
    expect(headers.get('mcp-method')).toBe('tools/call');
    expect(headers.get('mcp-name')).toBe('send_message');
    const body = JSON.parse(String(init?.body));
    expect(body.id).toBe(4);
    expect(body.params).toMatchObject({
      name: 'send_message',
      arguments: { to: ['ana@example.com'] },
      requestState: 's',
    });
    expect(
      body.params._meta['io.modelcontextprotocol/clientCapabilities'],
    ).toEqual({ elicitation: { form: {} } });
  });

  it('passes everything else on as it is', async () => {
    const list: RequestInit = {
      method: 'POST',
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    };
    expect(await send(list)).toBe(list);
    const token: RequestInit = {
      method: 'POST',
      body: 'grant_type=refresh_token',
    };
    expect(await send(token)).toBe(token);
  });
});

it('puts the answer next to the call, not inside it', () => {
  expect(
    confirmationParams({
      request: 'approval_choice',
      field: 'approval_choice',
      requestState: 's',
      value: 'ALLOW_ONCE',
    }),
  ).toEqual({
    requestState: 's',
    inputResponses: {
      approval_choice: {
        action: 'accept',
        content: { approval_choice: 'ALLOW_ONCE' },
      },
    },
  });
});

it('only Google asks', () => {
  expect(asksBeforeActing('https://gmailmcp.googleapis.com/mcp/v1')).toBe(true);
  expect(asksBeforeActing('https://googleapis.com.evil.example/mcp')).toBe(
    false,
  );
  expect(asksBeforeActing('https://mcp.notion.com/mcp')).toBe(false);
  expect(asksBeforeActing('not a url')).toBe(false);
});
