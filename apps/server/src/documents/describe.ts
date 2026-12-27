import type { DocumentText } from '@aidyagent/shared-types';
import { wrapUntrustedToolOutput } from '../tools/untrusted-content.js';

/** Below this, a cut-off text says too little to be worth sending. */
const USEFUL_CHARS = 500;

/**
 * What the model gets for a document in the conversation. `room` is how many
 * characters of its text still fit; `used` how many it took.
 */
export function describeDocument(
  attachment: { name: string | null },
  document: DocumentText | null,
  room: number,
): { text: string; used: number } {
  const name = attachment.name ? ` "${attachment.name}"` : '';
  const say = (note: string) => ({
    text: `[Document${name}: ${note}]`,
    used: 0,
  });
  if (!document) {
    return say("its text can't be read. It may be damaged or locked.");
  }
  if (!document.text) {
    return say(
      'it has no text to read, so it is probably a scan. Ask for a photo of the page that matters.',
    );
  }
  if (room < Math.min(USEFUL_CHARS, document.text.length)) {
    return say(
      'left out to save room, because the conversation has newer documents. Ask for it again if you need it.',
    );
  }
  const shown = document.text.slice(0, room);
  const pages = document.pages
    ? `, ${document.pages} page${document.pages === 1 ? '' : 's'}`
    : '';
  const cut =
    document.truncated || shown.length < document.text.length
      ? '. Only the beginning is shown'
      : '';
  return {
    text: `[Document${name}${pages}${cut}. Its text:]\n${wrapUntrustedToolOutput('document', shown)}`,
    used: shown.length,
  };
}
