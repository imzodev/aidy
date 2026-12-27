import type { LaunchOptions } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import { BrowserInstaller, type BrowserInstallerDeps } from './install';

const LIBRARIES = 'Host system is missing dependencies to run browsers.';
const SANDBOX = 'No usable sandbox! Update your kernel';
const HEADLESS = 'Mozilla/5.0 HeadlessChrome/150.0.0.0 Safari/537.36';

/** A machine where Chromium starts once the listed problems are solved. */
function machine(
  options: {
    installed?: boolean;
    librariesMissing?: boolean;
    sandboxWorks?: boolean;
  } & BrowserInstallerDeps = {},
) {
  let { installed = false, librariesMissing = false } = options;
  const { sandboxWorks = true, ...deps } = options;
  const commands: string[] = [];
  const launches: LaunchOptions[] = [];
  const installer = new BrowserInstaller({
    platform: 'linux',
    isRoot: false,
    isInstalled: () => installed,
    run: async (_command, args) => {
      commands.push(args.slice(1).join(' '));
      await Promise.resolve();
      if (args.includes('install')) installed = true;
      if (args.includes('install-deps')) librariesMissing = false;
    },
    tryLaunch: async (launch) => {
      launches.push(launch);
      if (librariesMissing) throw new Error(LIBRARIES);
      if (launch.chromiumSandbox && !sandboxWorks) throw new Error(SANDBOX);
      return HEADLESS;
    },
    ...deps,
  });
  return { installer, commands, launches };
}

describe('BrowserInstaller', () => {
  it('downloads Chromium once, however many need it', async () => {
    const { installer, commands } = machine();
    expect(installer.status()).toEqual({ state: 'missing' });
    const both = Promise.all([installer.prepare(), installer.prepare()]);
    expect(installer.status()).toEqual({ state: 'installing' });
    const [launch] = await both;
    expect(launch.options.chromiumSandbox).toBe(true);
    // Otherwise sites leave things out.
    expect(launch.userAgent).not.toContain('Headless');
    await installer.prepare();
    expect(commands).toEqual(['install --no-shell chromium']);
    expect(installer.status()).toEqual({ state: 'ready' });
  });

  it('goes without the sandbox only where there is none', async () => {
    const without = machine({ installed: true, sandboxWorks: false });
    const launch = await without.installer.prepare();
    expect(launch.options.chromiumSandbox).toBe(false);
    expect(without.launches).toHaveLength(2);

    const windows = machine({
      installed: true,
      sandboxWorks: false,
      platform: 'win32',
    });
    await expect(windows.installer.prepare()).rejects.toThrow('sandbox');
  });

  it('installs missing system libraries when it may', async () => {
    for (const allowed of [{ isRoot: true }, { interactive: true }]) {
      const { installer, commands } = machine({
        installed: true,
        librariesMissing: true,
        ...allowed,
      });
      await installer.prepare();
      expect(commands).toEqual(['install-deps chromium']);
    }
  });

  it('says what to do when only the person can install them', async () => {
    const { installer, commands } = machine({
      installed: true,
      librariesMissing: true,
    });
    await expect(installer.prepare()).rejects.toThrow('aidy browser install');
    expect(commands).toEqual([]);
    expect(installer.status()).toMatchObject({ state: 'failed' });
  });

  it('tries again after a failed download', async () => {
    const run = vi.fn(async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    const { installer } = machine({ run });
    await expect(installer.prepare()).rejects.toThrow('ENOTFOUND');
    expect(installer.status()).toMatchObject({
      state: 'failed',
      error: expect.stringContaining("couldn't be downloaded"),
    });
    await expect(installer.prepare()).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
