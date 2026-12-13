import { describe, expect, it, vi } from 'vitest';
import {
  buildSandboxedSpawn,
  detectSandbox,
  SEATBELT_PATH,
} from './sandbox.js';

describe('detectSandbox', () => {
  it('uses bubblewrap on Linux only when a trial run works', () => {
    expect(detectSandbox('linux', () => true)).toBe('bwrap');
    expect(detectSandbox('linux', () => false)).toBe('none');
  });

  it('uses sandbox-exec on macOS when it works', () => {
    const probe = vi.fn(() => true);
    expect(detectSandbox('darwin', probe)).toBe('seatbelt');
    expect(probe).toHaveBeenCalledWith(SEATBELT_PATH, expect.any(Array));
    expect(detectSandbox('darwin', () => false)).toBe('none');
  });

  it('has no sandbox on Windows', () => {
    const probe = vi.fn(() => true);
    expect(detectSandbox('win32', probe)).toBe('none');
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('buildSandboxedSpawn', () => {
  const paths = { cwd: '/ws/agent/src', writableRoot: '/ws/agent' };

  it('runs the shell directly without a sandbox', () => {
    expect(buildSandboxedSpawn('none', '/bin/sh', '-c', 'ls', paths)).toEqual({
      file: '/bin/sh',
      args: ['-c', 'ls'],
      env: {},
    });
  });

  it('makes everything read-only except the workspace and /tmp under bwrap', () => {
    const s = buildSandboxedSpawn('bwrap', '/bin/sh', '-c', 'ls', paths);
    expect(s.file).toBe('bwrap');
    const a = s.args.join(' ');
    expect(a).toContain('--ro-bind / /');
    expect(a).toContain('--tmpfs /tmp');
    expect(a).toContain('--bind /ws/agent /ws/agent');
    expect(a).toContain('--share-net');
    expect(a).toContain('--chdir /ws/agent/src');
    // The workspace bind must come after the read-only root to take effect.
    expect(s.args.indexOf('--bind')).toBeGreaterThan(
      s.args.indexOf('--ro-bind'),
    );
    expect(s.args.slice(-3)).toEqual(['/bin/sh', '-c', 'ls']);
    expect(s.env['npm_config_cache']).toBe('/tmp/.npm');
  });

  it('passes the workspace to the seatbelt profile', () => {
    const s = buildSandboxedSpawn('seatbelt', '/bin/sh', '-c', 'ls', paths);
    expect(s.file).toBe(SEATBELT_PATH);
    expect(s.args).toContain('WORKSPACE=/ws/agent');
    expect(s.args[s.args.indexOf('-p') + 1]).toContain('(deny file-write*)');
    expect(s.args.slice(-3)).toEqual(['/bin/sh', '-c', 'ls']);
  });
});
