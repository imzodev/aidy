import type { AnyMediaMessageContent } from '@whiskeysockets/baileys';
import type { OutgoingChannelFile } from '@aidyagent/shared-types';

/**
 * A file as WhatsApp shows it best: photos, videos and sound play in the chat.
 * Anything its apps may not play (GIF, WebP, WAV…) goes as a document.
 */
export function toWhatsAppFile(
  file: OutgoingChannelFile,
): AnyMediaMessageContent {
  const media = { url: file.path };
  switch (file.mimeType) {
    case 'image/jpeg':
    case 'image/png':
      return { image: media, mimetype: file.mimeType };
    case 'video/mp4':
      return { video: media, mimetype: file.mimeType };
    case 'audio/mpeg':
    case 'audio/mp3':
    case 'audio/mp4':
    case 'audio/aac':
      return { audio: media, mimetype: file.mimeType };
    default:
      return {
        document: media,
        mimetype: file.mimeType,
        fileName: file.name,
      };
  }
}
