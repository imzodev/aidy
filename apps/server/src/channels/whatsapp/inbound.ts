/**
 * Pure helpers for parsing inbound WhatsApp messages.
 *
 * Deliberately free of any Baileys socket dependency so they can be unit
 * tested in isolation. The socket-facing glue (LID→PN resolution, sending
 * replies) lives in service.ts.
 */

import type { ChannelMedia, ChannelMediaKind } from '@aidyagent/shared-types';

/** A subset of a Baileys message key, covering both PN and LID addressing. */
export interface InboundMessageKey {
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
  participant?: string | null;
  participantAlt?: string | null;
}

type Envelope = { message?: InboundMessageContent | null } | null;

/** A photo, recording, video or file. Sizes come as a number or a Long. */
export interface InboundMedia {
  mimetype?: string | null;
  fileLength?: number | { toNumber(): number } | null;
  seconds?: number | null;
  fileName?: string | null;
  title?: string | null;
  caption?: string | null;
  viewOnce?: boolean | null;
}

interface InboundLocation {
  degreesLatitude?: number | null;
  degreesLongitude?: number | null;
  name?: string | null;
  address?: string | null;
}

interface InboundContact {
  displayName?: string | null;
  vcard?: string | null;
}

/** The message content shapes that are read. */
export interface InboundMessageContent {
  conversation?: string | null;
  extendedTextMessage?: { text?: string | null } | null;
  imageMessage?: InboundMedia | null;
  audioMessage?: InboundMedia | null;
  videoMessage?: InboundMedia | null;
  /** A round video note. */
  ptvMessage?: InboundMedia | null;
  documentMessage?: InboundMedia | null;
  locationMessage?: InboundLocation | null;
  liveLocationMessage?: InboundLocation | null;
  contactMessage?: InboundContact | null;
  contactsArrayMessage?: { contacts?: InboundContact[] | null } | null;
  ephemeralMessage?: Envelope;
  viewOnceMessage?: Envelope;
  viewOnceMessageV2?: Envelope;
  viewOnceMessageV2Extension?: Envelope;
  documentWithCaptionMessage?: Envelope;
  /** One photo of an album. */
  associatedChildMessage?: Envelope;
}

/**
 * Strip the server (`@s.whatsapp.net`, `@lid`, …) and any device suffix
 * (`:12`) from a JID, returning the bare user id (phone number or LID number).
 */
export function bareId(jid: string | null | undefined): string {
  if (!jid) return '';
  return jid.split('@')[0]?.split(':')[0] ?? '';
}

/**
 * Status updates (stories) and WhatsApp Channels arrive like messages, but
 * nobody wrote them to Aidy, and answering a status would post one.
 */
export function isFeed(jid: string | null | undefined): boolean {
  return jid === 'status@broadcast' || jid?.endsWith('@newsletter') === true;
}

/** Takes a message out of the envelopes WhatsApp puts around it. */
function unwrap(message: InboundMessageContent | null | undefined): {
  content: InboundMessageContent;
  viewOnce: boolean;
} {
  let content = message ?? {};
  let viewOnce = false;
  for (;;) {
    const once =
      content.viewOnceMessage?.message ??
      content.viewOnceMessageV2?.message ??
      content.viewOnceMessageV2Extension?.message;
    const inner =
      once ??
      content.ephemeralMessage?.message ??
      content.documentWithCaptionMessage?.message ??
      content.associatedChildMessage?.message;
    if (!inner) return { content, viewOnce };
    viewOnce ||= Boolean(once);
    content = inner;
  }
}

function describeLocation(location: InboundLocation): string {
  const { degreesLatitude: lat, degreesLongitude: long } = location;
  const place = [location.name, location.address].filter(Boolean).join(', ');
  const map =
    typeof lat === 'number' && typeof long === 'number'
      ? `https://maps.google.com/?q=${lat},${long}`
      : '';
  return `📍 ${[place, map].filter(Boolean).join(' ') || 'Location'}`;
}

function describeContact(contact: InboundContact): string {
  const numbers = [
    ...(contact.vcard ?? '').matchAll(/^[\w.]*TEL[^:\n]*:(.+)$/gim),
  ]
    .map((match) => match[1]?.trim())
    .filter(Boolean);
  return `👤 ${[contact.displayName, ...numbers].filter(Boolean).join(' ') || 'Contact'}`;
}

/**
 * The text of an inbound message: what was written, a caption, or a location
 * or contact card in words. Empty when there is none (a photo, a sticker, a
 * reaction, protocol messages, …).
 */
export function extractText(
  message: InboundMessageContent | null | undefined,
): string {
  const { content } = unwrap(message);
  const media =
    content.imageMessage ?? content.videoMessage ?? content.documentMessage;
  const location = content.locationMessage ?? content.liveLocationMessage;
  const contacts =
    content.contactsArrayMessage?.contacts ??
    (content.contactMessage ? [content.contactMessage] : []);
  return (
    content.conversation ??
    content.extendedTextMessage?.text ??
    media?.caption ??
    (location
      ? describeLocation(location)
      : contacts.map(describeContact).join('\n'))
  );
}

/** The photo, recording, video or file in a message, without its content. */
export function extractMedia(
  message: InboundMessageContent | null | undefined,
): Omit<ChannelMedia, 'download'> | null {
  const { content, viewOnce } = unwrap(message);
  const found: Array<[ChannelMediaKind, InboundMedia | null | undefined]> = [
    ['image', content.imageMessage],
    ['audio', content.audioMessage],
    ['video', content.videoMessage ?? content.ptvMessage],
    ['document', content.documentMessage],
  ];
  for (const [kind, media] of found) {
    if (!media) continue;
    const size = media.fileLength;
    const sizeBytes = typeof size === 'object' ? size?.toNumber() : size;
    const name = media.fileName ?? media.title;
    return {
      kind,
      mimeType: media.mimetype ?? '',
      ...(name && { name }),
      ...(sizeBytes != null && { sizeBytes }),
      ...(media.seconds != null && { seconds: media.seconds }),
      ...((viewOnce || media.viewOnce) && { viewOnce: true }),
    };
  }
  return null;
}

/**
 * Resolve the set of identifiers for an inbound message's sender.
 *
 * WhatsApp addresses a contact either by phone number (PN, `@s.whatsapp.net`)
 * or by Linked Identity (LID, `@lid`). The same sender can appear under either
 * scheme across messages, and the phone-number mapping is not always present on
 * the message key. We therefore collect every id form available — resolving the
 * PN behind a LID when a resolver is supplied — so allowlist checks and session
 * keys match regardless of the scheme WhatsApp chose.
 *
 * - `primary` is the stable id used for the session key. The phone number is
 *   preferred (keeps continuity with pre-LID sessions and phone allowlists),
 *   falling back to the LID, then to whatever id is present.
 * - `candidates` is every bare id the sender might be matched against in an
 *   allowlist.
 */
export async function resolveSenderIds(
  key: InboundMessageKey,
  resolvePnForLid?: (lidJid: string) => Promise<string | null>,
): Promise<{ primary: string; candidates: string[] }> {
  const jids = [
    key.participant,
    key.participantAlt,
    key.remoteJid,
    key.remoteJidAlt,
  ].filter((j): j is string => !!j);

  const pnJid = jids.find((j) => j.endsWith('@s.whatsapp.net'));
  const lidJid = jids.find((j) => j.endsWith('@lid'));

  const candidates = new Set<string>();
  for (const j of jids) {
    const id = bareId(j);
    if (id) candidates.add(id);
  }

  // When only a LID is available, resolve the phone number behind it so that
  // phone-based allowlists (and pre-LID session keys) keep working.
  let resolvedPn = pnJid ? bareId(pnJid) : '';
  if (!resolvedPn && lidJid && resolvePnForLid) {
    try {
      const pn = await resolvePnForLid(lidJid);
      const id = bareId(pn);
      if (id) {
        resolvedPn = id;
        candidates.add(id);
      }
    } catch {
      // Best-effort: fall back to matching on the LID.
    }
  }

  const primary = resolvedPn || bareId(lidJid) || bareId(jids[0]) || '';
  return { primary, candidates: [...candidates] };
}
