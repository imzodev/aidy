/**
 * aidy browser install — gets the browser that agents use onto this machine.
 *
 * The installers run it. Aidy also downloads the browser when an agent first
 * needs it, but only a person can install the system libraries it needs on
 * Linux, since that takes root.
 */

import { BrowserInstaller } from '@aidyagent/server/browser-install';
import type { CommandResult } from '../types.js';

const INSTALL_HELP = `
Usage: aidy browser install

Download Chromium, the browser agents use, and check that it starts.

On Linux it also installs the system libraries Chromium needs if any are
missing. That takes root, so it may ask for your password (sudo).

Safe to run again: it only installs what is missing.

Options:
  -h, --help          Show this help message

Exit Codes:
  0  The browser is ready
  1  It couldn't be downloaded or doesn't start
`;

export async function browserInstallHandler(
  args: string[],
  installer: Pick<BrowserInstaller, 'prepare'> = new BrowserInstaller({
    interactive: true,
    onStep: (message) => console.log(`${message}…`),
  }),
): Promise<CommandResult> {
  if (args.includes('-h') || args.includes('--help')) {
    return { exitCode: 0, output: INSTALL_HELP };
  }
  try {
    const { options } = await installer.prepare();
    return {
      exitCode: 0,
      output: [
        '✓ The browser is ready',
        ...(options.chromiumSandbox === false
          ? [
              "  Chromium's own sandbox is off, because this machine or user doesn't allow it.",
            ]
          : []),
      ].join('\n'),
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { exitCode: 1, error: `✗ ${reason}` };
  }
}
