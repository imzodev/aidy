import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import type { ExecSandboxKind } from '@aidyagent/shared-types';

/**
 * Filesystem sandbox for exec_run. Inside it the whole filesystem is
 * read-only except the agent's workspace and private temp space; network stays
 * available so package installs and fetches keep working.
 */

type Probe = (file: string, args: string[]) => boolean;

const defaultProbe: Probe = (file, args) => {
  try {
    const r = spawnSync(file, args, { stdio: 'ignore', timeout: 5_000 });
    return r.status === 0;
  } catch {
    return false;
  }
};

export const SEATBELT_PATH = '/usr/bin/sandbox-exec';

/**
 * Find a sandbox that actually works here. A binary being installed is not
 * enough: bubblewrap needs unprivileged user namespaces, which some hosts
 * (containers, hardened kernels) disable, so run a trivial command through it.
 */
export function detectSandbox(
  platform: NodeJS.Platform,
  probe: Probe = defaultProbe,
): ExecSandboxKind {
  if (platform === 'linux') {
    return probe('bwrap', [
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--unshare-pid',
      '--die-with-parent',
      'true',
    ])
      ? 'bwrap'
      : 'none';
  }
  if (platform === 'darwin') {
    return probe(SEATBELT_PATH, ['-p', '(version 1)(allow default)', 'true'])
      ? 'seatbelt'
      : 'none';
  }
  return 'none';
}

// Writes allowed only in the workspace and temp dirs. /private/var/folders is
// macOS's per-user $TMPDIR.
export const SEATBELT_PROFILE = `(version 1)
(allow default)
(deny file-write*)
(allow file-write*
  (subpath (param "WORKSPACE"))
  (subpath "/private/tmp")
  (subpath "/private/var/folders")
  (literal "/dev/null")
  (literal "/dev/zero")
  (literal "/dev/tty")
  (subpath "/dev/fd"))`;

export type SandboxedSpawn = {
  file: string;
  args: string[];
  /** Env additions so tools that cache under $HOME write to temp instead. */
  env: Record<string, string>;
};

function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function buildSandboxedSpawn(
  kind: ExecSandboxKind,
  shell: string,
  shellFlag: string,
  command: string,
  paths: { cwd: string; writableRoot: string },
): SandboxedSpawn {
  if (kind === 'bwrap') {
    return {
      file: 'bwrap',
      args: [
        '--ro-bind',
        '/',
        '/',
        '--dev',
        '/dev',
        '--proc',
        '/proc',
        '--tmpfs',
        '/tmp',
        // Bind sources come from the host, so this works even when the
        // workspace lives under /tmp.
        '--bind',
        paths.writableRoot,
        paths.writableRoot,
        '--unshare-pid',
        '--unshare-ipc',
        '--unshare-uts',
        '--share-net',
        '--die-with-parent',
        '--new-session',
        '--chdir',
        paths.cwd,
        shell,
        shellFlag,
        command,
      ],
      env: { npm_config_cache: '/tmp/.npm', XDG_CACHE_HOME: '/tmp/.cache' },
    };
  }
  if (kind === 'seatbelt') {
    // Seatbelt matches real paths (/var -> /private/var on macOS).
    const workspace = realpathOr(paths.writableRoot);
    return {
      file: SEATBELT_PATH,
      args: [
        '-D',
        `WORKSPACE=${workspace}`,
        '-p',
        SEATBELT_PROFILE,
        shell,
        shellFlag,
        command,
      ],
      env: {
        npm_config_cache: '/private/tmp/aidy-npm-cache',
        XDG_CACHE_HOME: '/private/tmp/aidy-cache',
      },
    };
  }
  return { file: shell, args: [shellFlag, command], env: {} };
}
