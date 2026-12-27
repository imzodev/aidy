import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServerConfig } from '@aidyagent/config';
import { InMemoryMcpOAuthStore, McpAuthRequiredError } from '../mcp/oauth';
import { MicrosoftAccounts } from './accounts';

const outlook: McpServerConfig = {
  id: 'outlook',
  transport: 'http',
  url: 'https://graph.microsoft.com/v1.0',
  auth: { type: 'oauth', scopes: ['offline_access', 'Mail.Send'] },
};
const tokens = (n: number) => ({
  token_type: 'Bearer',
  access_token: `access-${n}`,
  refresh_token: `refresh-${n}`,
  expires_in: 3600,
});

describe('MicrosoftAccounts', () => {
  let store: InMemoryMcpOAuthStore;
  let answers: Array<Record<string, unknown> | 'offline'>;
  let sent: Array<{ path: string; params: Record<string, string> }>;
  let waits: number[];
  let accounts: MicrosoftAccounts;

  beforeEach(() => {
    store = new InMemoryMcpOAuthStore();
    answers = [];
    sent = [];
    waits = [];
    accounts = new MicrosoftAccounts({
      store,
      sharedClientId: 'aidy-app',
      wait: async (ms) => {
        waits.push(ms);
        // Lets other work in, as a real wait does.
        await new Promise((resolve) => setImmediate(resolve));
      },
      fetchFn: async (url, init) => {
        const path = String(url).split('/').pop() ?? '';
        sent.push({
          path,
          params: Object.fromEntries(init?.body as URLSearchParams),
        });
        if (path === 'devicecode') {
          return Response.json({
            device_code: 'device-1',
            user_code: 'ABCD1234',
            verification_uri: 'https://microsoft.com/devicelogin',
            expires_in: 900,
            interval: 5,
          });
        }
        const answer = answers.shift() ?? { error: 'authorization_pending' };
        if (answer === 'offline') throw new TypeError('fetch failed');
        return Response.json(answer, { status: 'error' in answer ? 400 : 200 });
      },
    });
  });

  const signedIn = () =>
    vi.waitFor(() =>
      expect(accounts.status('outlook').status).toBe('signed_in'),
    );
  const failed = async () => {
    await vi.waitFor(() =>
      expect(accounts.status('outlook').status).toBe('failed'),
    );
    return accounts.status('outlook').error;
  };

  it('gives a code to type and signs in once it was typed', async () => {
    answers = [
      { error: 'authorization_pending' },
      'offline',
      { error: 'slow_down' },
      tokens(1),
    ];
    const onSignedIn = vi.fn(async () => {});
    const code = await accounts.start(outlook, onSignedIn);
    expect(code).toMatchObject({
      userCode: 'ABCD1234',
      verificationUrl: 'https://microsoft.com/devicelogin',
    });
    expect(accounts.status('outlook')).toEqual({ status: 'waiting' });

    await signedIn();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([5000, 5000, 5000, 10_000]);
    expect(sent[0]?.params).toEqual({
      client_id: 'aidy-app',
      scope: 'offline_access Mail.Send',
    });
    expect(sent.at(-1)?.params).toEqual({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: 'aidy-app',
      device_code: 'device-1',
    });
    expect(await accounts.accessToken(outlook)).toBe('access-1');
  });

  it('uses the client ID of the server if it has one', async () => {
    answers = [tokens(1)];
    await accounts.start(
      { ...outlook, auth: { type: 'oauth', clientId: 'own-app' } },
      async () => {},
    );
    await signedIn();
    expect(sent[0]?.params['client_id']).toBe('own-app');
  });

  it('says why a sign-in did not work', async () => {
    answers = [{ error: 'authorization_declined' }];
    await accounts.start(outlook, async () => {});
    expect(await failed()).toContain('cancelled');

    answers = [
      {
        error: 'invalid_client',
        error_description: 'AADSTS7000218: Allow public flows. Trace ID: 1',
      },
    ];
    await accounts.start(outlook, async () => {});
    expect(accounts.status('outlook').status).toBe('waiting');
    expect(await failed()).toBe('AADSTS7000218: Allow public flows.');
  });

  it('saves nothing once the sign-in was cancelled', async () => {
    const onSignedIn = vi.fn(async () => {});
    await accounts.start(outlook, onSignedIn);
    accounts.cancel('outlook');
    answers = [tokens(1)];
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(accounts.status('outlook')).toEqual({ status: 'none' });
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(await store.load('outlook')).toBeNull();
  });

  describe('renewing', () => {
    beforeEach(async () => {
      await store.save('outlook', { tokens: tokens(1), accessExpiresAt: 0 });
    });

    it('happens once for calls made side by side, and keeps the new token', async () => {
      answers = [tokens(2)];
      const both = await Promise.all([
        accounts.accessToken(outlook),
        accounts.accessToken(outlook),
      ]);
      expect(both).toEqual(['access-2', 'access-2']);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.params).toMatchObject({
        grant_type: 'refresh_token',
        refresh_token: 'refresh-1',
      });
      expect((await store.load('outlook'))?.tokens?.refresh_token).toBe(
        'refresh-2',
      );
      expect(await accounts.accessToken(outlook)).toBe('access-2');
      expect(sent).toHaveLength(1);
    });

    it('asks to sign in again when Microsoft ended the sign-in', async () => {
      answers = [{ error: 'invalid_grant' }];
      await expect(accounts.accessToken(outlook)).rejects.toBeInstanceOf(
        McpAuthRequiredError,
      );
      expect((await store.load('outlook'))?.tokens).toBeUndefined();
    });

    it('keeps the sign-in when Microsoft only has a problem', async () => {
      answers = [{ error: 'temporarily_unavailable' }];
      await expect(accounts.accessToken(outlook)).rejects.toThrow(
        'temporarily_unavailable',
      );
      expect((await store.load('outlook'))?.tokens).toBeDefined();
    });
  });
});
