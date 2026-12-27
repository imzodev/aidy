import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServerConfig } from '@aidyagent/config';
import { createMcpClientService, type McpClientService } from '../mcp/client';
import {
  InMemoryMcpOAuthStore,
  McpAuthRequiredError,
  McpOAuthService,
} from '../mcp/oauth';
import { EnvPlaceholderResolver } from '../mcp/placeholder-resolver';
import type { OAuthStateStore } from '../providers/oauth/state-store';
import { connectorNeedsApproval } from '../tools/connector-policy';
import { MicrosoftAccounts } from './accounts';
import { createMicrosoftConnector } from './connector';

const outlook: McpServerConfig = {
  id: 'outlook',
  transport: 'http',
  url: 'https://graph.microsoft.com/v1.0',
  auth: { type: 'oauth', clientId: 'app', scopes: ['Mail.Send'] },
};

type Call = {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Headers;
  body: unknown;
};

describe('Outlook', () => {
  let store: InMemoryMcpOAuthStore;
  let client: McpClientService;
  let calls: Call[];
  let answer: (call: Call) => Response | undefined;

  beforeEach(async () => {
    calls = [];
    answer = () => undefined;
    store = new InMemoryMcpOAuthStore();
    await store.save('outlook', {
      tokens: { access_token: 't1', token_type: 'Bearer', refresh_token: 'r1' },
      accessExpiresAt: Date.now() + 3600_000,
    });
    const accounts = new MicrosoftAccounts({
      store,
      fetchFn: async () =>
        Response.json({
          token_type: 'Bearer',
          access_token: 't2',
          expires_in: 9,
        }),
    });
    client = createMcpClientService({
      uvxRepairer: null,
      oauth: new McpOAuthService({
        store,
        flowStates: {} as OAuthStateStore,
        resolver: new EnvPlaceholderResolver({}),
      }),
      openMicrosoft: createMicrosoftConnector({
        accounts,
        getTimezone: () => 'America/Mexico_City',
        fetchFn: async (input, init) => {
          const url = new URL(String(input));
          const call: Call = {
            method: init?.method ?? 'GET',
            path: url.pathname.replace('/v1.0', ''),
            query: Object.fromEntries(url.searchParams),
            headers: new Headers(init?.headers),
            body:
              typeof init?.body === 'string'
                ? JSON.parse(init.body)
                : undefined,
          };
          calls.push(call);
          return answer(call) ?? new Response(null, { status: 202 });
        },
      }),
    });
  });

  afterEach(() => client.disconnectAll());

  const use = async (tool: string, args: Record<string, unknown>) => {
    if (!client.isConnected('outlook')) await client.connect(outlook);
    const result = await client.callTool('outlook', tool, args);
    const [first] = result.content;
    const text = first?.type === 'text' ? first.text : '';
    return { isError: result.isError === true, text };
  };
  const ok = async (tool: string, args: Record<string, unknown>) => {
    const { isError, text } = await use(tool, args);
    expect(text).not.toBe('');
    expect(isError, text).toBe(false);
    return JSON.parse(text);
  };

  it('needs a sign-in, then offers its tools like any connector', async () => {
    await expect(
      client.connect({ ...outlook, id: 'other' }),
    ).rejects.toBeInstanceOf(McpAuthRequiredError);

    await client.connect(outlook);
    const readOnly = client
      .getTools('outlook')
      .filter((tool) => tool.readOnly)
      .map((tool) => tool.name);
    expect(readOnly).toEqual(['search_messages', 'get_message', 'list_events']);
    const asks = client
      .getTools('outlook')
      .filter(({ name, readOnly: reads }) =>
        connectorNeedsApproval(`outlook::${name}`, reads === true),
      )
      .map((tool) => tool.name);
    expect(asks).toEqual([
      'send_message',
      'reply_to_message',
      'move_message',
      'create_event',
      'update_event',
      'delete_event',
    ]);
    const send = client
      .getTools('outlook')
      .find((tool) => tool.name === 'send_message');
    expect(send?.inputSchema).toMatchObject({
      required: ['to', 'subject', 'body'],
      additionalProperties: false,
    });
  });

  it('lists the inbox, and searches everywhere', async () => {
    answer = () =>
      Response.json({
        value: [
          {
            id: 'm1',
            subject: 'Quote',
            from: { emailAddress: { name: 'Ana', address: 'ana@example.com' } },
            toRecipients: [],
            isRead: false,
            bodyPreview: 'Hi',
          },
          { id: 'm2', isRead: true },
        ],
      });
    const inbox = await ok('search_messages', {});
    expect(inbox.messages[0]).toMatchObject({
      messageId: 'm1',
      from: 'Ana <ana@example.com>',
      unread: true,
    });
    expect(calls[0]).toMatchObject({
      path: '/me/mailFolders/inbox/messages',
      query: { $orderby: 'receivedDateTime desc', $top: '10' },
    });
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer t1');

    const found = await ok('search_messages', {
      query: 'subject:"quote"',
      unreadOnly: true,
    });
    expect(found.messages).toHaveLength(1);
    expect(calls[1]?.path).toBe('/me/messages');
    expect(calls[1]?.query['$search']).toBe('"subject:\\"quote\\""');
    expect(calls[1]?.query['$filter']).toBeUndefined();
  });

  it('reads an email as text, with the names of its attachments', async () => {
    answer = ({ path }) =>
      path.endsWith('/attachments')
        ? Response.json({ value: [{ name: 'quote.pdf', size: 9 }] })
        : Response.json({
            id: 'a/b=',
            hasAttachments: true,
            body: { contentType: 'html', content: '<p>Hi <b>there</b></p>' },
          });
    const message = await ok('get_message', { messageId: 'a/b=' });
    expect(message).toMatchObject({
      body: 'Hi there',
      attachments: [{ name: 'quote.pdf' }],
    });
    expect(calls[0]?.path).toBe('/me/messages/a%2Fb%3D');
    expect(calls[0]?.headers.get('prefer')).toBe(
      'outlook.body-content-type="text"',
    );
  });

  it('sends an email', async () => {
    await ok('send_message', {
      to: ['ana@example.com'],
      subject: 'Quote',
      body: 'It is $250',
    });
    expect(calls).toMatchObject([
      {
        method: 'POST',
        path: '/me/sendMail',
        body: {
          message: {
            subject: 'Quote',
            body: { contentType: 'text', content: 'It is $250' },
            toRecipients: [{ emailAddress: { address: 'ana@example.com' } }],
          },
        },
      },
    ]);
  });

  it('refuses arguments it does not know, so none is silently ignored', async () => {
    const { isError } = await use('send_message', {
      to: ['ana@example.com'],
      subject: 'Quote',
      body: 'x',
      sendAt: 'tomorrow',
    });
    expect(isError).toBe(true);
    expect(calls).toEqual([]);
  });

  describe('a reply', () => {
    const reply = {
      messageId: 'm1',
      to: ['ana@example.com'],
      body: 'Yes <ok>\nBye',
    };
    const draft = {
      id: 'd1',
      body: {
        contentType: 'html',
        content: '<html><body lang="en">Old</body>',
      },
    };

    it('goes to the people named, above the original', async () => {
      answer = ({ path }) =>
        path.endsWith('createReply') ? Response.json(draft) : undefined;
      await ok('reply_to_message', reply);
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
        'POST /me/messages/m1/createReply',
        'PATCH /me/messages/d1',
        'POST /me/messages/d1/send',
      ]);
      expect(calls[1]?.body).toEqual({
        toRecipients: [{ emailAddress: { address: 'ana@example.com' } }],
        ccRecipients: [],
        body: {
          contentType: 'html',
          content:
            '<html><body lang="en"><div>Yes &lt;ok&gt;<br>Bye</div><br>Old</body>',
        },
      });
    });

    it('can be left for the person to send', async () => {
      answer = ({ path }) =>
        path.endsWith('createReply') ? Response.json(draft) : undefined;
      expect(await ok('create_reply_draft', reply)).toEqual({
        saved: true,
        messageId: 'd1',
      });
      expect(calls.map((c) => c.method)).toEqual(['POST', 'PATCH']);
    });

    it('leaves no draft behind when it could not be written', async () => {
      answer = ({ path, method }) => {
        if (path.endsWith('createReply')) return Response.json(draft);
        if (method !== 'PATCH') return undefined;
        return Response.json(
          { error: { code: 'ErrorInvalidRecipients', message: 'Bad address' } },
          { status: 400 },
        );
      };
      const { isError, text } = await use('reply_to_message', reply);
      expect(isError).toBe(true);
      expect(text).toContain('Bad address (ErrorInvalidRecipients)');
      expect(calls.at(-1)).toMatchObject({
        method: 'DELETE',
        path: '/me/messages/d1',
      });
    });
  });

  describe('the calendar', () => {
    it("is read in the owner's time zone", async () => {
      answer = () =>
        Response.json({
          value: [
            {
              id: 'e1',
              subject: 'Lunch',
              start: {
                dateTime: '2026-03-09T13:00:00.0000000',
                timeZone: 'America/Mexico_City',
              },
            },
          ],
        });
      const { events } = await ok('list_events', {
        from: '2026-03-09T00:00',
        to: '2026-03-10T00:00',
      });
      expect(events[0]).toMatchObject({
        eventId: 'e1',
        title: 'Lunch',
        start: '2026-03-09T13:00:00',
      });
      expect(calls[0]).toMatchObject({
        path: '/me/calendarView',
        query: {
          startDateTime: '2026-03-09T06:00:00.000Z',
          endDateTime: '2026-03-10T06:00:00.000Z',
          $top: '25',
        },
      });
      expect(calls[0]?.headers.get('prefer')).toBe(
        'outlook.timezone="America/Mexico_City"',
      );
    });

    it('gets events, all-day ones from midnight to midnight', async () => {
      answer = () => Response.json({ id: 'e1' });
      await ok('create_event', {
        title: 'Fair',
        start: '2026-03-09T00:00',
        end: '2026-03-10T00:00',
        timeZone: 'Europe/Madrid',
        attendees: ['ana@example.com'],
      });
      expect(calls[0]?.body).toEqual({
        subject: 'Fair',
        start: { dateTime: '2026-03-09T00:00', timeZone: 'Europe/Madrid' },
        end: { dateTime: '2026-03-10T00:00', timeZone: 'Europe/Madrid' },
        isAllDay: true,
        attendees: [
          { emailAddress: { address: 'ana@example.com' }, type: 'required' },
        ],
      });
      const wrong = await use('create_event', {
        title: 'Fair',
        start: '2026-03-09T00:00Z',
        end: '2026-03-10T00:00',
      });
      expect(wrong.isError).toBe(true);
    });

    it('only changes the event whose title was given', async () => {
      answer = ({ method }) =>
        method === 'GET'
          ? Response.json({ id: 'e1', subject: 'Board meeting' })
          : undefined;
      const wrong = await use('delete_event', {
        eventId: 'e1',
        title: 'Lunch',
      });
      expect(wrong.isError).toBe(true);
      expect(wrong.text).toContain('is called "Board meeting"');
      expect(calls.map((c) => c.method)).toEqual(['GET']);

      await ok('delete_event', { eventId: 'e1', title: 'Board meeting' });
      expect(calls.at(-1)?.method).toBe('DELETE');

      const half = await use('update_event', {
        eventId: 'e1',
        title: 'Board meeting',
        start: '2026-03-09T10:00',
      });
      expect(half.text).toContain('both the start and the end');
    });
  });

  it('renews the token when Microsoft does not accept it', async () => {
    answer = ({ headers }) =>
      headers.get('authorization') === 'Bearer t1'
        ? new Response(null, { status: 401 })
        : Response.json({ value: [] });
    expect(await ok('search_messages', {})).toEqual({ messages: [] });
    expect(calls).toHaveLength(2);
  });

  it('shows as signed out once the sign-in is gone', async () => {
    await client.connect(outlook);
    expect(await client.authStatus(outlook)).toBe('signed_in');
    await store.save('outlook', {});
    const { isError, text } = await use('search_messages', {});
    expect(isError).toBe(true);
    expect(text).toContain('requires sign-in');
    expect(await client.authStatus(outlook)).toBe('needs_sign_in');
  });
});
