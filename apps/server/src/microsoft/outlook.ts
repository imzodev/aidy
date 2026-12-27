/**
 * Outlook email and calendar as a connector.
 *
 * Runs inside Aidy, but is an MCP server like the others, so choosing tools per
 * agent, approvals and "always allow" rules work the same for it.
 *
 * What a person is asked to approve is a tool's arguments. So the tools take
 * what matters in words (who gets an email, which event is cancelled), not only
 * an id nobody can read.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { convert } from 'html-to-text';
import { z } from 'zod';
import { fromZonedTime } from '../assistant/when.js';
import type { GraphClient } from './graph';

export type OutlookOptions = {
  graph: GraphClient;
  /** Time zone for times that come without one. */
  getTimezone: () => string;
};

const BODY_MAX = 20_000;
const LIST_MAX = 50;
/** Graph wants the property it sorts by in the filter too. */
const ANY_DATE = 'receivedDateTime ge 1900-01-01T00:00:00Z';
const TEXT_BODY = 'outlook.body-content-type="text"';
const MESSAGE_FIELDS =
  'id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,isDraft,hasAttachments,bodyPreview';
const EVENT_FIELDS =
  'id,subject,start,end,isAllDay,isCancelled,location,organizer,attendees,bodyPreview,webLink';

const FOLDERS = {
  inbox: 'inbox',
  sent: 'sentitems',
  drafts: 'drafts',
  archive: 'archive',
  deleted: 'deleteditems',
  junk: 'junkemail',
} as const;
const folderNames = Object.keys(FOLDERS) as [keyof typeof FOLDERS];

const recipientSchema = z.object({
  emailAddress: z
    .object({ name: z.string().nullish(), address: z.string().nullish() })
    .nullish(),
});
const bodySchema = z.object({ contentType: z.string(), content: z.string() });
const messageSchema = z.object({
  id: z.string(),
  subject: z.string().nullish(),
  from: recipientSchema.nullish(),
  toRecipients: z.array(recipientSchema).nullish(),
  ccRecipients: z.array(recipientSchema).nullish(),
  receivedDateTime: z.string().nullish(),
  isRead: z.boolean().nullish(),
  isDraft: z.boolean().nullish(),
  hasAttachments: z.boolean().nullish(),
  bodyPreview: z.string().nullish(),
  body: bodySchema.nullish(),
});
const momentSchema = z.object({ dateTime: z.string(), timeZone: z.string() });
const eventSchema = z.object({
  id: z.string(),
  subject: z.string().nullish(),
  start: momentSchema.nullish(),
  end: momentSchema.nullish(),
  isAllDay: z.boolean().nullish(),
  isCancelled: z.boolean().nullish(),
  location: z.object({ displayName: z.string().nullish() }).nullish(),
  organizer: recipientSchema.nullish(),
  attendees: z
    .array(
      recipientSchema.extend({
        status: z.object({ response: z.string().nullish() }).nullish(),
      }),
    )
    .nullish(),
  bodyPreview: z.string().nullish(),
  webLink: z.string().nullish(),
});
const attachmentSchema = z.object({
  name: z.string().nullish(),
  contentType: z.string().nullish(),
  size: z.number().nullish(),
});
const listOf = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ value: z.array(item) });

const addresses = z.array(z.string().email()).max(100);
const limit = z.number().int().min(1).max(LIST_MAX).default(10);
const localTime = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/,
    'Use a local time like 2026-03-09T15:30, without an offset',
  );
const timeZone = z
  .string()
  .refine(isTimeZone, 'Use a time zone like America/Mexico_City')
  .optional()
  .describe("Time zone of the times, if it isn't the owner's.");
const eventTitle = z
  .string()
  .describe(
    "The event's current title, exactly. It shows the person which event this is.",
  );

export function createOutlookServer({
  graph,
  getTimezone,
}: OutlookOptions): McpServer {
  const server = new McpServer({ name: 'outlook', version: '1.0.0' });
  const reads = { readOnlyHint: true };
  const writes = { readOnlyHint: false };

  server.registerTool(
    'search_messages',
    {
      description:
        'List emails, newest first. Without a query it lists the inbox.',
      annotations: reads,
      inputSchema: z
        .object({
          query: z
            .string()
            .min(1)
            .optional()
            .describe(
              'Words to look for. Also understands from:, to:, subject: and received>=2026-03-01.',
            ),
          folder: z
            .enum(folderNames)
            .optional()
            .describe('Only this folder. A query looks everywhere without it.'),
          unreadOnly: z.boolean().default(false),
          limit,
        })
        .strict(),
    },
    async ({ query, folder, unreadOnly, limit: count }) => {
      const where = folder ?? (query ? undefined : 'inbox');
      const path = where ? `/me/mailFolders/${FOLDERS[where]}` : '/me';
      const found = listOf(messageSchema).parse(
        await graph.request(`${path}/messages`, {
          query: {
            $select: MESSAGE_FIELDS,
            // Graph can't combine a search with a filter or an order.
            ...(query
              ? {
                  $search: `"${query.replace(/["\\]/g, '\\$&')}"`,
                  $top: String(unreadOnly ? LIST_MAX : count),
                }
              : {
                  $filter: unreadOnly
                    ? `${ANY_DATE} and isRead eq false`
                    : ANY_DATE,
                  $orderby: 'receivedDateTime desc',
                  $top: String(count),
                }),
          },
        }),
      );
      return json({
        messages: found.value
          .filter((message) => !unreadOnly || message.isRead === false)
          .slice(0, count)
          .map(describeMessage),
      });
    },
  );

  server.registerTool(
    'get_message',
    {
      description:
        'Read one email: its text, who it went to and the names of its attachments.',
      annotations: reads,
      inputSchema: z.object({ messageId: z.string().min(1) }).strict(),
    },
    async ({ messageId }) => {
      const message = messageSchema.parse(
        await graph.request(messagePath(messageId), {
          query: { $select: `${MESSAGE_FIELDS},body` },
          prefer: [TEXT_BODY],
        }),
      );
      const attachments = message.hasAttachments
        ? listOf(attachmentSchema).parse(
            await graph.request(`${messagePath(messageId)}/attachments`, {
              query: { $select: 'name,contentType,size' },
            }),
          ).value
        : [];
      const { preview: _shownInFull, ...rest } = describeMessage(message);
      return json({ ...rest, ...readBody(message.body), attachments });
    },
  );

  const newEmail = {
    to: addresses.min(1),
    cc: addresses.optional(),
    bcc: addresses.optional(),
    subject: z.string().min(1).max(255),
    body: z.string().min(1).describe('Plain text.'),
  };

  server.registerTool(
    'create_draft',
    {
      description:
        'Save an email in the Drafts folder, for the person to check and send from Outlook.',
      annotations: writes,
      inputSchema: z.object(newEmail).strict(),
    },
    async (email) => {
      const draft = messageSchema.parse(
        await graph.request('/me/messages', {
          method: 'POST',
          body: outgoing(email),
        }),
      );
      return json({ saved: true, messageId: draft.id });
    },
  );

  server.registerTool(
    'send_message',
    {
      description:
        'Send a new email. To answer one, use reply_to_message so it stays in the conversation.',
      annotations: writes,
      inputSchema: z.object(newEmail).strict(),
    },
    async (email) => {
      await graph.request('/me/sendMail', {
        method: 'POST',
        body: { message: outgoing(email) },
      });
      return json({ sent: true });
    },
  );

  const reply = z
    .object({
      messageId: z.string().min(1).describe('The email to answer.'),
      to: addresses.min(1),
      cc: addresses.optional(),
      body: z
        .string()
        .min(1)
        .describe('Plain text. The original is quoted below it.'),
    })
    .strict();

  /** Saves a reply in the Drafts folder and returns its id. */
  const draftReply = async ({
    messageId,
    to,
    cc,
    body,
  }: z.infer<typeof reply>): Promise<string> => {
    const draft = messageSchema.parse(
      await graph.request(`${messagePath(messageId)}/createReply`, {
        method: 'POST',
      }),
    );
    const path = messagePath(draft.id);
    try {
      await graph.request(path, {
        method: 'PATCH',
        body: {
          toRecipients: to.map(recipient),
          ccRecipients: (cc ?? []).map(recipient),
          body: aboveOriginal(body, draft.body),
        },
      });
    } catch (error) {
      // Don't leave a half-written reply among the person's drafts.
      await graph.request(path, { method: 'DELETE' }).catch(() => undefined);
      throw error;
    }
    return draft.id;
  };

  server.registerTool(
    'create_reply_draft',
    {
      description:
        'Save an answer to an email in the Drafts folder, for the person to check and send from Outlook.',
      annotations: writes,
      inputSchema: reply,
    },
    async (answer) =>
      json({ saved: true, messageId: await draftReply(answer) }),
  );

  server.registerTool(
    'reply_to_message',
    {
      description:
        'Answer an email in its conversation. It goes to exactly the addresses in "to" and "cc", so list everyone who should get it.',
      annotations: writes,
      inputSchema: reply,
    },
    async (answer) => {
      const draftId = await draftReply(answer);
      await graph.request(`${messagePath(draftId)}/send`, { method: 'POST' });
      return json({ sent: true });
    },
  );

  server.registerTool(
    'move_message',
    {
      description: 'Move an email to another folder, e.g. to archive it.',
      annotations: writes,
      inputSchema: z
        .object({
          messageId: z.string().min(1),
          folder: z.enum(folderNames),
        })
        .strict(),
    },
    async ({ messageId, folder }) => {
      const moved = messageSchema.parse(
        await graph.request(`${messagePath(messageId)}/move`, {
          method: 'POST',
          body: { destinationId: FOLDERS[folder] },
        }),
      );
      // An email gets a new id in its new folder.
      return json({ moved: true, messageId: moved.id });
    },
  );

  server.registerTool(
    'list_events',
    {
      description:
        'List what is on the calendar between two times, including repeating events.',
      annotations: reads,
      inputSchema: z
        .object({
          from: localTime,
          to: localTime,
          timeZone,
          limit: limit.default(25),
        })
        .strict(),
    },
    async ({ from, to, timeZone: zone = getTimezone(), limit: count }) => {
      const found = listOf(eventSchema).parse(
        await graph.request('/me/calendarView', {
          query: {
            startDateTime: toUtc(from, zone),
            endDateTime: toUtc(to, zone),
            $select: EVENT_FIELDS,
            $orderby: 'start/dateTime',
            $top: String(count),
          },
          prefer: [`outlook.timezone="${zone}"`],
        }),
      );
      return json({ timeZone: zone, events: found.value.map(describeEvent) });
    },
  );

  const eventDetails = {
    location: z.string().max(500).optional(),
    body: z.string().optional().describe('Plain text notes.'),
    attendees: addresses
      .optional()
      .describe('Outlook emails them an invitation.'),
  };

  server.registerTool(
    'create_event',
    {
      description:
        'Add an event to the calendar. From midnight to midnight makes it all-day.',
      annotations: writes,
      inputSchema: z
        .object({
          title: z.string().min(1).max(255),
          start: localTime,
          end: localTime,
          timeZone,
          ...eventDetails,
        })
        .strict(),
    },
    async ({ title, start, end, timeZone: zone = getTimezone(), ...rest }) => {
      const event = eventSchema.parse(
        await graph.request('/me/events', {
          method: 'POST',
          body: {
            subject: title,
            ...times(start, end, zone),
            ...details(rest),
          },
        }),
      );
      return json({
        created: true,
        eventId: event.id,
        link: event.webLink ?? undefined,
      });
    },
  );

  /** Makes sure the event is the one whose title the person was shown. */
  const checkTitle = async (path: string, title: string): Promise<void> => {
    const { subject } = eventSchema.parse(
      await graph.request(path, { query: { $select: 'id,subject' } }),
    );
    if ((subject ?? '').trim() !== title.trim()) {
      throw new Error(
        `Nothing was changed: that event is called "${subject ?? ''}", not "${title}".`,
      );
    }
  };

  server.registerTool(
    'update_event',
    {
      description:
        'Change an event. Only what is given changes. If it has guests, Outlook tells them.',
      annotations: writes,
      inputSchema: z
        .object({
          eventId: z.string().min(1),
          title: eventTitle,
          newTitle: z.string().min(1).max(255).optional(),
          start: localTime.optional().describe('Give the end too.'),
          end: localTime.optional().describe('Give the start too.'),
          timeZone,
          ...eventDetails,
          attendees: addresses
            .optional()
            .describe('The complete new guest list, not only who to add.'),
        })
        .strict(),
    },
    async ({
      eventId,
      title,
      newTitle,
      start,
      end,
      timeZone: zone = getTimezone(),
      ...rest
    }) => {
      if ((start === undefined) !== (end === undefined)) {
        throw new Error('Give both the start and the end.');
      }
      const changes = {
        ...(newTitle !== undefined && { subject: newTitle }),
        ...(start !== undefined &&
          end !== undefined &&
          times(start, end, zone)),
        ...details(rest),
      };
      if (Object.keys(changes).length === 0) {
        throw new Error('Say what to change.');
      }
      await checkTitle(eventPath(eventId), title);
      await graph.request(eventPath(eventId), {
        method: 'PATCH',
        body: changes,
      });
      return json({ updated: true });
    },
  );

  server.registerTool(
    'delete_event',
    {
      description:
        'Delete an event. If the person organized it, its guests get a cancellation.',
      annotations: writes,
      inputSchema: z
        .object({ eventId: z.string().min(1), title: eventTitle })
        .strict(),
    },
    async ({ eventId, title }) => {
      await checkTitle(eventPath(eventId), title);
      await graph.request(eventPath(eventId), { method: 'DELETE' });
      return json({ deleted: true });
    },
  );

  return server;
}

const json = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
});

const messagePath = (id: string) => `/me/messages/${encodeURIComponent(id)}`;
const eventPath = (id: string) => `/me/events/${encodeURIComponent(id)}`;

const recipient = (address: string) => ({ emailAddress: { address } });

const plainText = (content: string) => ({ contentType: 'text', content });

const outgoing = (email: {
  to: string[];
  cc?: string[] | undefined;
  bcc?: string[] | undefined;
  subject: string;
  body: string;
}) => ({
  subject: email.subject,
  body: plainText(email.body),
  toRecipients: email.to.map(recipient),
  ccRecipients: (email.cc ?? []).map(recipient),
  bccRecipients: (email.bcc ?? []).map(recipient),
});

/** The reply above the quoted original that Outlook put in the draft. */
function aboveOriginal(
  reply: string,
  original: z.infer<typeof bodySchema> | null | undefined,
) {
  if (original?.contentType.toLowerCase() !== 'html') {
    return plainText([reply, original?.content ?? ''].join('\n\n').trim());
  }
  const html = `<div>${escapeHtml(reply).replace(/\r?\n/g, '<br>')}</div><br>`;
  const { content } = original;
  const start = /<body[^>]*>/i.exec(content);
  const at = start ? start.index + start[0].length : 0;
  return {
    contentType: 'html',
    content: content.slice(0, at) + html + content.slice(at),
  };
}

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function describeRecipient(
  person: z.infer<typeof recipientSchema> | null | undefined,
): string | undefined {
  const { name, address } = person?.emailAddress ?? {};
  if (!address) return name ?? undefined;
  return name && name !== address ? `${name} <${address}>` : address;
}

const describeMessage = (message: z.infer<typeof messageSchema>) => ({
  messageId: message.id,
  subject: message.subject ?? '',
  from: describeRecipient(message.from),
  to: (message.toRecipients ?? []).map(describeRecipient),
  ...(message.ccRecipients?.length && {
    cc: message.ccRecipients.map(describeRecipient),
  }),
  received: message.receivedDateTime ?? undefined,
  unread: message.isRead === false,
  ...(message.isDraft && { draft: true }),
  hasAttachments: message.hasAttachments ?? false,
  preview: message.bodyPreview ?? '',
});

function readBody(body: z.infer<typeof bodySchema> | null | undefined) {
  if (!body) return { body: '' };
  // Some emails come as HTML even when text was asked for.
  const text = (
    body.contentType.toLowerCase() === 'html'
      ? convert(body.content, {
          wordwrap: false,
          selectors: [{ selector: 'img', format: 'skip' }],
        })
      : body.content
  ).trim();
  return text.length > BODY_MAX
    ? { body: text.slice(0, BODY_MAX), shortened: true }
    : { body: text };
}

const describeEvent = (event: z.infer<typeof eventSchema>) => ({
  eventId: event.id,
  title: event.subject ?? '',
  start: withoutFraction(event.start?.dateTime),
  end: withoutFraction(event.end?.dateTime),
  ...(event.isAllDay && { allDay: true }),
  ...(event.isCancelled && { cancelled: true }),
  ...(event.location?.displayName && { location: event.location.displayName }),
  organizer: describeRecipient(event.organizer),
  ...(event.attendees?.length && {
    attendees: event.attendees.map((person) => ({
      who: describeRecipient(person),
      response: person.status?.response ?? undefined,
    })),
  }),
  ...(event.bodyPreview && { notes: event.bodyPreview }),
});

/** Graph writes 15:30 as 15:30:00.0000000. */
const withoutFraction = (time: string | undefined): string | undefined =>
  time?.replace(/\.\d+$/, '');

const times = (start: string, end: string, zone: string) => ({
  start: { dateTime: start, timeZone: zone },
  end: { dateTime: end, timeZone: zone },
  isAllDay: isMidnight(start) && isMidnight(end) && start !== end,
});

const isMidnight = (time: string): boolean => /T00:00(:00)?$/.test(time);

const details = (given: {
  location?: string | undefined;
  body?: string | undefined;
  attendees?: string[] | undefined;
}) => ({
  ...(given.location !== undefined && {
    location: { displayName: given.location },
  }),
  ...(given.body !== undefined && { body: plainText(given.body) }),
  ...(given.attendees !== undefined && {
    attendees: given.attendees.map((address) => ({
      ...recipient(address),
      type: 'required',
    })),
  }),
});

const toUtc = (local: string, zone: string): string =>
  fromZonedTime(local.split(/[-T:]/).map(Number), zone).toISOString();

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
