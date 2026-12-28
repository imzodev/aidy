import { describe, expect, it, vi } from 'vitest';
import { getCommand, getGroup } from './index.js';
import { browserInstallHandler } from './browser.js';

const ready = (chromiumSandbox: boolean) => ({
  prepare: vi.fn(async () => ({
    options: { chromiumSandbox },
    userAgent: 'Chrome',
  })),
});

describe('aidy browser install', () => {
  it('is registered', () => {
    expect(getCommand('browser install')).toBeDefined();
    expect(getGroup('browser')?.commands).toHaveProperty('browser install');
  });

  it('installs the browser', async () => {
    const installer = ready(true);
    const result = await browserInstallHandler([], installer);
    expect(installer.prepare).toHaveBeenCalledOnce();
    expect(result).toEqual({ exitCode: 0, output: '✓ The browser is ready' });
  });

  it('says when it runs without a sandbox', async () => {
    const { output } = await browserInstallHandler([], ready(false));
    expect(output).toContain('sandbox is off');
  });

  it('fails with the reason', async () => {
    const result = await browserInstallHandler([], {
      prepare: () => Promise.reject(new Error('no space left on device')),
    });
    expect(result.exitCode).toBe(1);
    expect(result.error).toContain('no space left on device');
  });

  it('only shows help when asked to', async () => {
    const installer = ready(true);
    const { output } = await browserInstallHandler(['--help'], installer);
    expect(output).toContain('Usage: aidy browser install');
    expect(installer.prepare).not.toHaveBeenCalled();
  });
});
