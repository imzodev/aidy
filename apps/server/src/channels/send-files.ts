import type { OutgoingChannelFile } from '@aidyagent/shared-types';

/**
 * Sends the files of a reply. The reply itself may already say "here it is",
 * so a file that can't be sent is named in the chat.
 */
export async function sendFiles(
  files: readonly OutgoingChannelFile[],
  via: {
    sendFile: (file: OutgoingChannelFile) => Promise<boolean>;
    sendText: (text: string) => Promise<unknown>;
  },
): Promise<void> {
  for (const file of files) {
    if (await via.sendFile(file)) continue;
    await via.sendText(`⚠️ The file "${file.name}" couldn't be sent.`);
  }
}
