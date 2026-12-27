import { z } from 'zod';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  MICROSOFT_GRAPH_URL,
  type GraphRequest,
} from '@aidyagent/shared-types';

export type GraphClientOptions = {
  /** `renew` is set when Microsoft didn't accept the last token. */
  getToken: (renew: boolean) => Promise<string>;
  fetchFn?: FetchLike | undefined;
};

const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

/** Calls Microsoft Graph as the person who signed in. */
export class GraphClient {
  constructor(private readonly options: GraphClientOptions) {}

  /** The answer, or undefined for calls that have none. */
  async request(path: string, request: GraphRequest = {}): Promise<unknown> {
    let response = await this.send(path, request, false);
    if (response.status === 401) {
      response = await this.send(path, request, true);
    }
    if (!response.ok) throw new Error(await describeError(response));
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : undefined;
  }

  private async send(
    path: string,
    { method = 'GET', query, body, prefer }: GraphRequest,
    renew: boolean,
  ): Promise<Response> {
    const url = new URL(`${MICROSOFT_GRAPH_URL}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, value);
    }
    return (this.options.fetchFn ?? fetch)(url, {
      method,
      headers: {
        Authorization: `Bearer ${await this.options.getToken(renew)}`,
        ...(prefer && { Prefer: prefer.join(', ') }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }
}

async function describeError(response: Response): Promise<string> {
  if (response.status === 429) {
    const seconds = response.headers.get('retry-after');
    return `Microsoft is limiting requests. Try again in ${seconds ?? '60'} seconds.`;
  }
  const parsed = errorSchema.safeParse(
    await response.json().catch(() => undefined),
  );
  return parsed.success
    ? `${parsed.data.error.message} (${parsed.data.error.code})`
    : `Microsoft answered with an error (${response.status})`;
}
