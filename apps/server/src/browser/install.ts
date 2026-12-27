/**
 * Gets Chromium onto the machine, and works out how it can be started there.
 *
 * The installers do this up front through `aidy browser install`. The server
 * does it again when a browser is needed, because an update can bring a newer
 * Playwright, which needs a newer Chromium.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { chromium, type LaunchOptions } from 'playwright-core';
import type { BrowserInstallStatus } from '@aidyagent/shared-types';

/** How Chromium starts on this machine. */
export type BrowserLaunch = {
  options: LaunchOptions;
  userAgent: string;
};

type RunCommand = (command: string, args: string[]) => Promise<void>;

export type BrowserInstallerDeps = {
  /** Injectable for tests. */
  isInstalled?: () => boolean;
  run?: RunCommand;
  tryLaunch?: (options: LaunchOptions) => Promise<string>;
  platform?: NodeJS.Platform;
  isRoot?: boolean;
  /** The person is at the terminal, so `sudo` can ask for a password. */
  interactive?: boolean;
  onStep?: (message: string) => void;
  onChange?: () => void;
};

/** Playwright's own checks, and what the system says when one is missing. */
const LIBRARIES_MISSING =
  /missing dependencies|error while loading shared libraries/i;
const NO_SANDBOX_HERE = /sandbox/i;

const BASE_OPTIONS: LaunchOptions = {
  headless: true,
  // The full browser. Playwright's default is a cut-down one.
  channel: 'chromium',
  // The server closes its browsers itself when it stops.
  handleSIGINT: false,
  handleSIGTERM: false,
  handleSIGHUP: false,
};

const HOW_TO_FIX = 'Run "aidy browser install" on the machine Aidy runs on.';

function playwrightCli(): string {
  const { resolve } = createRequire(import.meta.url);
  return join(dirname(resolve('playwright-core/package.json')), 'cli.js');
}

const runCommand =
  (interactive: boolean): RunCommand =>
  (command, args) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: interactive ? 'inherit' : ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      let errors = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        errors = `${errors}${chunk.toString()}`.slice(-2_000);
      });
      child.once('error', reject);
      child.once('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errors.trim() || `exit code ${code}`));
      });
    });

/** Starts Chromium once, and returns what it calls itself. */
async function launchOnce(options: LaunchOptions): Promise<string> {
  const browser = await chromium.launch(options);
  try {
    const page = await browser.newPage();
    return await page.evaluate(() => navigator.userAgent);
  } finally {
    await browser.close();
  }
}

export class BrowserInstaller {
  private readonly deps: Required<BrowserInstallerDeps>;
  private preparing: Promise<BrowserLaunch> | undefined;
  private launch: BrowserLaunch | undefined;
  private error: string | undefined;

  constructor(deps: BrowserInstallerDeps = {}) {
    this.deps = {
      isInstalled: () => existsSync(chromium.executablePath()),
      run: runCommand(deps.interactive ?? false),
      tryLaunch: launchOnce,
      platform: process.platform,
      isRoot: process.getuid?.() === 0,
      interactive: false,
      onStep: () => {},
      onChange: () => {},
      ...deps,
    };
  }

  status(): BrowserInstallStatus {
    if (this.preparing && !this.deps.isInstalled()) {
      return { state: 'installing' };
    }
    if (this.error) return { state: 'failed', error: this.error };
    return { state: this.deps.isInstalled() ? 'ready' : 'missing' };
  }

  /** Installs what is missing. Calls made meanwhile wait for the same one. */
  prepare(): Promise<BrowserLaunch> {
    // An update or a cleanup can take the program away while Aidy runs.
    if (this.launch && this.deps.isInstalled()) {
      return Promise.resolve(this.launch);
    }
    this.preparing ??= this.install()
      .then((launch) => {
        this.launch = launch;
        this.error = undefined;
        return launch;
      })
      .catch((err: unknown) => {
        this.error = err instanceof Error ? err.message : String(err);
        throw err;
      })
      .finally(() => {
        this.preparing = undefined;
        this.deps.onChange();
      });
    this.deps.onChange();
    return this.preparing;
  }

  /** Installs the libraries Chromium needs. Only Linux comes without them. */
  private async installLibraries(): Promise<void> {
    const { run, isRoot, onStep } = this.deps;
    onStep('Installing the system libraries Chromium needs');
    try {
      // Knows Debian and Ubuntu, and calls sudo by itself.
      await run(process.execPath, [
        playwrightCli(),
        'install-deps',
        'chromium',
      ]);
    } catch (err) {
      // Elsewhere, the distribution's own Chromium brings the same libraries.
      const manager = [
        ['/usr/bin/dnf', 'install', '-y', 'chromium'],
        ['/usr/bin/pacman', '-S', '--noconfirm', 'chromium'],
      ].find(([command]) => existsSync(command ?? ''));
      if (!manager) throw err;
      const [command = '', ...args] = isRoot ? manager : ['sudo', ...manager];
      await run(command, args);
    }
  }

  private async install(): Promise<BrowserLaunch> {
    const { isInstalled, run, onStep } = this.deps;
    if (!isInstalled()) {
      onStep('Downloading Chromium (about 200 MB)');
      await run(process.execPath, [
        playwrightCli(),
        'install',
        '--no-shell',
        'chromium',
      ]).catch((err: unknown) => {
        throw new Error(
          `Chromium couldn't be downloaded: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
    try {
      return await this.start();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!LIBRARIES_MISSING.test(message)) {
        throw new Error(`Chromium doesn't start: ${message.slice(0, 500)}`, {
          cause: err,
        });
      }
      if (!this.deps.isRoot && !this.deps.interactive) {
        throw new Error(
          `Chromium needs system libraries that aren't installed. ${HOW_TO_FIX}`,
          { cause: err },
        );
      }
      await this.installLibraries();
      return this.start();
    }
  }

  private async start(): Promise<BrowserLaunch> {
    const { tryLaunch, platform, isRoot } = this.deps;
    // Chromium's own sandbox doesn't work for root, and some distributions
    // block it for programs they didn't package.
    const withSandbox = platform !== 'linux' || !isRoot;
    let options = { ...BASE_OPTIONS, chromiumSandbox: withSandbox };
    let userAgent: string;
    try {
      userAgent = await tryLaunch(options);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (
        !withSandbox ||
        platform !== 'linux' ||
        LIBRARIES_MISSING.test(message) ||
        !NO_SANDBOX_HERE.test(message)
      ) {
        throw err;
      }
      options = { ...BASE_OPTIONS, chromiumSandbox: false };
      userAgent = await tryLaunch(options);
    }
    return {
      options,
      // Without a window Chromium calls itself "HeadlessChrome", and sites
      // then leave things out, though a person can see and use this browser.
      userAgent: userAgent.replace('HeadlessChrome', 'Chrome'),
    };
  }
}
