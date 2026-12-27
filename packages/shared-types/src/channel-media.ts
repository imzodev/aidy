/**
 * Photos, voice notes and files in chat channels (WhatsApp, Discord), in both
 * directions.
 */

/** Largest file taken from a chat. */
export const CHANNEL_MEDIA_MAX_BYTES = 25 * 1024 * 1024;
/** Largest photo a model is shown; providers refuse bigger ones. */
export const CHANNEL_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** Longest voice note that is written down. */
export const VOICE_NOTE_MAX_SECONDS = 10 * 60;
/** Most a chat can store in a day: anyone may write to an open channel. */
export const CHANNEL_MEDIA_BYTES_PER_DAY = 200 * 1024 * 1024;
/** Most files answered in one go. */
export const CHANNEL_MEDIA_PER_TURN_MAX = 10;
/** Room for a document's text in one request to the model. */
export const DOCUMENT_TEXT_MAX_CHARS = 30_000;
/** Same, for all documents of a conversation together; newest first. */
export const DOCUMENTS_TEXT_MAX_CHARS = 60_000;

/** How a tool names a file received in the chat: `attachment:<id>`. */
export const ATTACHMENT_REF_PREFIX = 'attachment:';

export type ChannelMediaKind = 'image' | 'audio' | 'video' | 'document';

/** Something other than text in a received message. */
export type ChannelMedia = {
  kind: ChannelMediaKind;
  mimeType: string;
  name?: string;
  sizeBytes?: number;
  /** Length of a recording, as the sender's app reports it. */
  seconds?: number;
  /** Sent to be opened once, which linked devices can't do. */
  viewOnce?: boolean;
  /**
   * Fetches the content, and fails once it is over `maxBytes`: the size above
   * is only what the sender claims.
   */
  download: (maxBytes: number) => Promise<Uint8Array>;
};

/** What a received message says and carries. */
export type ChannelContent = {
  text: string;
  media: ChannelMedia[];
};

/** Kept in the metadata of a message that came with files. */
export type MessageMediaNotes = {
  /** Said only to the model. */
  notes: string[];
  /** Attachments the model is told about only through the notes. */
  covered: string[];
};

/** A received message once its files are stored and its voice notes heard. */
export type PreparedMessage = MessageMediaNotes & {
  /** What the chat shows: text, captions and what was said. */
  text: string;
  attachmentIds: string[];
};

export type ReceivedFile = {
  bytes: Uint8Array;
  mimeType: string;
  name?: string;
};

/** A file on this computer, on its way to a chat. */
export type OutgoingChannelFile = {
  /** Absolute path. */
  path: string;
  mimeType: string;
  name: string;
};

/** What to send back to a chat. Empty text means files only, or nothing. */
export type ChannelReply = {
  text: string;
  files: OutgoingChannelFile[];
};

export type ChatFileResult =
  | { ok: true; file: OutgoingChannelFile }
  | { ok: false; error: string };

/** The text of a document. */
export type DocumentText = {
  text: string;
  /** Known for PDFs. */
  pages?: number;
  /** More text follows than was read. */
  truncated: boolean;
};
