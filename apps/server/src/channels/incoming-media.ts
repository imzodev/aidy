import {
  ATTACHMENT_REF_PREFIX,
  CHANNEL_IMAGE_MAX_BYTES,
  CHANNEL_MEDIA_MAX_BYTES,
  CHANNEL_MEDIA_PER_TURN_MAX,
  VOICE_NOTE_MAX_SECONDS,
  type AudioClip,
  type ChannelContent,
  type ChannelMedia,
  type ChannelMediaKind,
  type PreparedMessage,
  type ReceivedFile,
  type TranscriptionResult,
} from '@aidyagent/shared-types';
import type { FastifyBaseLogger } from 'fastify';
import { kindForMimeType } from '../attachments/service.js';

export type IncomingMediaDeps = {
  /** Absent = voice notes can't be heard. */
  transcribe?: ((clip: AudioClip) => Promise<TranscriptionResult>) | undefined;
  /** Bytes this chat may still store today. */
  roomLeft: () => Promise<number>;
  /** Stores a file and returns its attachment id. */
  save: (file: ReceivedFile) => Promise<string>;
  logger: FastifyBaseLogger;
};

const LABELS: Record<ChannelMediaKind, string> = {
  image: 'Photo',
  audio: 'Voice note',
  video: 'Video',
  document: 'File',
};

const NAME_MAX = 100;
/** Files fetched at the same time, over all chats: each is held in memory. */
const FETCHES_MAX = 3;
const SAY_SO = 'Tell them briefly, in their language, and ask them to';

/** Text formats that customers send, all read and stored as plain text. */
const TEXT_TYPES =
  /^(text\/(plain|csv|xml|markdown|tab-separated-values)|application\/(xml|json|csv))$/;
const TEXT_NAMES = /\.(txt|csv|tsv|xml|json|md)$/i;

const baseType = (mimeType: string): string =>
  mimeType.split(';')[0]?.trim().toLowerCase() ?? '';

/** The sender picks the name, so it must not pass for the server's words. */
const cleanName = (name: string | undefined): string | undefined => {
  const clean = name
    ?.replace(/[\p{Cc}\p{Cf}[\]"<>\\/]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);
  return clean || undefined;
};

const duration = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

/** A photo or recording sent "as a file" is still one. */
function kindOf(media: ChannelMedia, mimeType: string): ChannelMediaKind {
  if (media.kind !== 'document') return media.kind;
  const kind = kindForMimeType(mimeType);
  return kind === 'image' || kind === 'audio' || kind === 'video'
    ? kind
    : 'document';
}

/** The type a file is stored as, or undefined for one Aidy can't take. */
function storedType(
  kind: ChannelMediaKind,
  mimeType: string,
  name: string | undefined,
): string | undefined {
  if (kindForMimeType(mimeType) === kind) return mimeType;
  if (
    kind === 'document' &&
    (TEXT_TYPES.test(mimeType) || (name && TEXT_NAMES.test(name)))
  ) {
    return 'text/plain';
  }
  return undefined;
}

type Outcome = {
  /** Shown in the chat: what was said, or a stand-in for a missing file. */
  text?: string;
  note: string;
  attachmentId?: string;
  /** The note says it all; the model isn't given the file. */
  covered?: boolean;
};

let fetching = 0;
const queue: Array<() => void> = [];

async function oneOfFew<T>(work: () => Promise<T>): Promise<T> {
  if (fetching >= FETCHES_MAX) {
    await new Promise<void>((resolve) => queue.push(resolve));
  } else {
    fetching++;
  }
  try {
    return await work();
  } finally {
    // The place goes straight to the next in line, if there is one.
    const next = queue.shift();
    if (next) next();
    else fetching--;
  }
}

/**
 * Fetches and stores what came with a message, hears its voice notes, and puts
 * into words what the model can't be given. The agent then answers for itself, so the
 * person is told in their own language.
 */
export async function prepareMessage(
  content: ChannelContent,
  deps: IncomingMediaDeps,
): Promise<PreparedMessage> {
  const lines = content.text ? [content.text] : [];
  const prepared: PreparedMessage = {
    text: '',
    attachmentIds: [],
    notes: [],
    covered: [],
  };
  for (const item of content.media.slice(0, CHANNEL_MEDIA_PER_TURN_MAX)) {
    const outcome = await oneOfFew(() => prepareMedia(item, deps));
    if (outcome.text) lines.push(outcome.text);
    prepared.notes.push(outcome.note);
    if (outcome.attachmentId === undefined) continue;
    prepared.attachmentIds.push(outcome.attachmentId);
    if (outcome.covered) prepared.covered.push(outcome.attachmentId);
  }
  prepared.text = lines.join('\n');
  return prepared;
}

async function prepareMedia(
  item: ChannelMedia,
  deps: IncomingMediaDeps,
): Promise<Outcome> {
  const mimeType = baseType(item.mimeType);
  const kind = kindOf(item, mimeType);
  const name = cleanName(item.name);
  const label = LABELS[kind];
  const what = `a ${label.toLowerCase()}${name ? ` "${name}"` : ''}`;
  const missing = (note: string): Outcome => ({
    text: `📎 ${name ?? label}`,
    note: `[They sent ${what}${note}]`,
  });

  if (item.viewOnce) {
    return missing(
      ` to be viewed once, which can't be opened here. ${SAY_SO} send it normally.`,
    );
  }
  if (kind === 'audio' && (item.seconds ?? 0) > VOICE_NOTE_MAX_SECONDS) {
    return missing(
      ` of ${duration(item.seconds ?? 0)}, but you can only listen to ${VOICE_NOTE_MAX_SECONDS / 60} minutes. ${SAY_SO} send a shorter one or write it.`,
    );
  }
  const type = storedType(kind, mimeType, name);
  if (type === undefined) {
    return missing(
      ` of a type you can't open. ${SAY_SO} send it as a PDF, a photo or text.`,
    );
  }
  const room = await deps.roomLeft();
  if (room <= 0) {
    return missing(
      `, but this chat has sent too many files today. ${SAY_SO} write it, or send it tomorrow.`,
    );
  }
  const limit = Math.min(CHANNEL_MEDIA_MAX_BYTES, room);
  const tooBig = ` that is too big. ${SAY_SO} send a smaller one.`;
  if ((item.sizeBytes ?? 0) > limit) return missing(tooBig);

  let bytes: Uint8Array;
  let attachmentId: string;
  try {
    bytes = await item.download(limit);
    attachmentId = await deps.save({
      bytes,
      mimeType: type,
      ...(name !== undefined && { name }),
    });
  } catch (err) {
    if (err instanceof FileTooBigError) return missing(tooBig);
    deps.logger.warn({ err, kind }, 'channel: could not fetch a received file');
    return missing(` that didn't arrive. ${SAY_SO} send it again.`);
  }

  // Lets the agent pass the file on, e.g. to the owner.
  const ref = `[${label}${name ? ` "${name}"` : ''}: ${ATTACHMENT_REF_PREFIX}${attachmentId}]`;
  const covered = (note: string, text?: string): Outcome => ({
    attachmentId,
    covered: true,
    note: `${ref} [${note}]`,
    ...(text !== undefined && { text }),
  });
  switch (kind) {
    case 'audio': {
      const { note, text } = await hear(bytes, type, deps);
      return covered(note, text);
    }
    case 'video':
      return covered(
        "You can't watch videos. If it matters, say so and ask for a photo or a description.",
      );
    case 'image':
      return bytes.length > CHANNEL_IMAGE_MAX_BYTES
        ? covered(
            `It is too big for you to see. ${SAY_SO} send it as a normal photo.`,
          )
        : { attachmentId, note: ref };
    case 'document':
      return { attachmentId, note: ref };
  }
}

async function hear(
  bytes: Uint8Array,
  mimeType: string,
  deps: IncomingMediaDeps,
): Promise<Pick<Outcome, 'text' | 'note'>> {
  const heard = await deps.transcribe?.({ bytes, mimeType });
  if (!heard?.ok) {
    return {
      note: `You can't listen to it right now. ${SAY_SO} write it instead.`,
    };
  }
  return heard.text
    ? {
        text: heard.text,
        note: 'What it says is in the message, written down automatically: a word may be wrong.',
      }
    : {
        note: `Nothing could be understood in it. ${SAY_SO} repeat it or write it.`,
      };
}

export class FileTooBigError extends Error {
  constructor() {
    super('The file is over the size limit');
    this.name = 'FileTooBigError';
  }
}

/** Collects a download, giving up once it is over the limit. */
export async function readLimited(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) throw new FileTooBigError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
