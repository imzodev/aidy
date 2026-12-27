import { describe, expect, it } from 'vitest';
import { browserIdFor, isAidyBrowser, isBrowserHandover } from './browser.js';

describe('isAidyBrowser', () => {
  const documented = {
    transport: 'stdio' as const,
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
  };

  it('is the Playwright server as its makers document it', () => {
    expect(isAidyBrowser(documented)).toBe(true);
    expect(isAidyBrowser({ ...documented, args: ['@playwright/mcp'] })).toBe(
      true,
    );
  });

  it('leaves alone what somebody set up differently', () => {
    for (const change of [
      { args: ['-y', '@playwright/mcp@latest', '--browser=firefox'] },
      { args: ['-y', '@playwright/mcp@0.0.40'] },
      { args: ['-y', 'some-other-server'] },
      { args: [] },
      { command: 'node' },
      { env: { PLAYWRIGHT_MCP_CDP_ENDPOINT: 'http://localhost:9222' } },
      { transport: 'http' as const },
    ]) {
      expect(isAidyBrowser({ ...documented, ...change })).toBe(false);
    }
  });
});

describe('browserIdFor', () => {
  const call = {
    agentId: 'sales',
    sessionId: 's1',
    guest: false,
    privateChat: false,
  };

  it('keeps customers and private chats out of the agent’s own browser', () => {
    expect(browserIdFor(call)).toBe('sales');
    expect(browserIdFor({ ...call, guest: true })).toBe('chat:s1');
    expect(browserIdFor({ ...call, privateChat: true })).toBe('chat:s1');
  });
});

describe('isBrowserHandover', () => {
  it('only matches the tool that asks the person', () => {
    expect(isBrowserHandover('playwright::browser_ask_person')).toBe(true);
    expect(isBrowserHandover('playwright::browser_click')).toBe(false);
    expect(isBrowserHandover('browser_ask_person')).toBe(false);
  });
});
