/**
 * Questions a service asks before it runs a call.
 *
 * Google's connectors want a person to confirm calls that reach somebody else,
 * such as sending an email or inviting guests. Instead of running the call they
 * answer with a question (MCP 2026-07-28, "multi round-trip requests"); the
 * call runs when it is made again with the chosen answer. A client that doesn't
 * say it can ask gets an error.
 *
 * The SDK in use speaks an older version of the protocol, which these servers
 * accept for everything else. So only the tool calls are sent in the new form.
 */

import { z } from 'zod';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  accountOf,
  type McpConfirmation,
  type McpConfirmationReply,
} from '@aidyagent/shared-types';

const PROTOCOL_VERSION = '2026-07-28';
const HEADER_SAFE = /^[\x21-\x7e]+$/;

/** Whether the server at this address asks its own questions. */
export const asksBeforeActing = (url: string): boolean =>
  accountOf({ url }) === 'google';

/** Sends tool calls in the form that lets the server ask a question. */
export function withConfirmations(fetchFn?: FetchLike): FetchLike {
  return (url, init) => (fetchFn ?? fetch)(url, upgradeToolCall(init));
}

function upgradeToolCall(init: RequestInit | undefined) {
  if (init?.method !== 'POST' || typeof init.body !== 'string') return init;
  const message = parseToolCall(init.body);
  if (!message) return init;
  const headers = new Headers(init.headers);
  headers.set('MCP-Protocol-Version', PROTOCOL_VERSION);
  headers.set('Mcp-Method', 'tools/call');
  headers.set('Mcp-Name', message.params.name);
  const params = {
    ...message.params,
    _meta: {
      ...message.params._meta,
      'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
      'io.modelcontextprotocol/clientInfo': { name: 'Aidy', version: '1.0.0' },
      'io.modelcontextprotocol/clientCapabilities': {
        elicitation: { form: {} },
      },
    },
  };
  return { ...init, headers, body: JSON.stringify({ ...message, params }) };
}

const toolCallSchema = z
  .object({
    method: z.literal('tools/call'),
    params: z
      .object({
        name: z.string().regex(HEADER_SAFE),
        _meta: z.record(z.unknown()).optional(),
      })
      .passthrough(),
  })
  .passthrough();

function parseToolCall(body: string) {
  try {
    return toolCallSchema.safeParse(JSON.parse(body)).data;
  } catch {
    // Not JSON, e.g. a token request.
    return undefined;
  }
}

const questionSchema = z.object({
  method: z.literal('elicitation/create'),
  params: z.object({
    mode: z.literal('form').optional(),
    message: z.string(),
    requestedSchema: z.object({
      properties: z.record(
        z
          .object({
            title: z.string().optional(),
            description: z.string().optional(),
            enum: z.array(z.string()).optional(),
            enumNames: z.array(z.string()).optional(),
            oneOf: z
              .array(z.object({ const: z.string(), title: z.string() }))
              .optional(),
          })
          .passthrough(),
      ),
      required: z.array(z.string()).optional(),
    }),
  }),
});

const inputRequiredSchema = z.object({
  inputRequests: z.record(questionSchema),
  requestState: z.string().optional(),
});

/** Answers that mean no: Aidy always offers its own way to refuse. */
const REFUSES = /^(deny|decline|reject|refuse|cancel|block|disallow|no)(_|$)/i;

/**
 * The question in a tool result. Undefined when the call ran, null when the
 * service wants something other than a choice between answers.
 */
export function readConfirmation(
  result: unknown,
): McpConfirmation | null | undefined {
  const type = (result as { resultType?: unknown } | null)?.resultType;
  if (type !== 'input_required') return undefined;
  const parsed = inputRequiredSchema.safeParse(result);
  if (!parsed.success) return null;
  const requests = Object.entries(parsed.data.inputRequests);
  const [first] = requests;
  if (!first || requests.length > 1) return null;
  const [request, { params }] = first;
  const { properties, required } = params.requestedSchema;
  const fields = required ?? Object.keys(properties);
  const field = fields[0];
  const choice = field === undefined ? undefined : properties[field];
  if (field === undefined || !choice || fields.length > 1) return null;

  const options = (
    choice.oneOf?.map((o) => ({ value: o.const, label: o.title })) ??
    choice.enum?.map((value, i) => ({
      value,
      label: choice.enumNames?.[i] ?? value,
    })) ??
    []
  ).filter((option) => !REFUSES.test(option.value));
  if (options.length === 0) return null;
  const { requestState } = parsed.data;
  return {
    message: params.message,
    question: choice.title ?? choice.description ?? '',
    options,
    replyTo: {
      request,
      field,
      ...(requestState !== undefined && { requestState }),
    },
  };
}

/** What to add to the same call so that it carries the answer. */
export function confirmationParams(
  reply: McpConfirmationReply,
): Record<string, unknown> {
  const { request, field, value, requestState } = reply;
  return {
    ...(requestState !== undefined && { requestState }),
    inputResponses: {
      [request]: { action: 'accept', content: { [field]: value } },
    },
  };
}
