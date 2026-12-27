/**
 * Signing in to Microsoft accounts, at work, at school or personal.
 *
 * The person types a short code on Microsoft's page (device authorization
 * grant). Nothing has to come back to Aidy's address, so it works the same on
 * localhost, on an IP address and behind a domain, and one app registration can
 * serve every install. The app is a public client: it has no secret to paste,
 * leak or renew.
 */

import { z } from 'zod';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpServerConfig } from '@aidyagent/config';
import type {
  McpSignInCode,
  McpSignInCodeStatus,
  MicrosoftLoginError,
  MicrosoftSignIn,
} from '@aidyagent/shared-types';
import { McpAuthRequiredError, type McpOAuthStore } from '../mcp/oauth';

/**
 * Aidy's own app registration, so that people only have to sign in. Until there
 * is one, each install brings its own (`AIDY_MICROSOFT_CLIENT_ID`, or a client
 * ID typed in while connecting).
 */
export const AIDY_MICROSOFT_APP_ID: string | undefined = undefined;

/** Work, school and personal accounts alike. */
const LOGIN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** Renew a bit early, so a token doesn't run out on the way. */
const RENEW_BEFORE_MS = 2 * 60_000;
const SLOW_DOWN_MS = 5_000;

const codeSchema = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string().url(),
  expires_in: z.number(),
  interval: z.number().default(5),
});
const tokensSchema = z.object({
  access_token: z.string(),
  token_type: z.string(),
  refresh_token: z.string().optional(),
  expires_in: z.number(),
  scope: z.string().optional(),
});
const errorSchema = z.object({
  error: z.string(),
  error_description: z.string().optional(),
});

type Tokens = z.infer<typeof tokensSchema>;

export type MicrosoftAccountsOptions = {
  store: McpOAuthStore;
  /** App registration to use when a server doesn't bring its own. */
  sharedClientId?: string | undefined;
  /** Injectable for tests. */
  fetchFn?: FetchLike | undefined;
  wait?: ((ms: number) => Promise<void>) | undefined;
};

export class MicrosoftAccounts {
  private readonly signIns = new Map<string, MicrosoftSignIn>();
  private readonly renewing = new Map<string, Promise<string>>();

  constructor(private readonly options: MicrosoftAccountsOptions) {}

  /** Whether signing in works without the person setting up an app first. */
  get hasSharedApp(): boolean {
    return this.options.sharedClientId !== undefined;
  }

  /**
   * Gets a code for the person to type, and waits in the background until they
   * have. `onSignedIn` runs once the tokens are saved.
   */
  async start(
    config: McpServerConfig,
    onSignedIn: () => Promise<void>,
  ): Promise<McpSignInCode> {
    this.cancel(config.id);
    const response = await this.post('devicecode', {
      client_id: this.clientId(config),
      scope: scopesOf(config),
    });
    if (!response.ok) throw new Error(await explain(response));
    const code = codeSchema.parse(await response.json());
    const expiresAt = Date.now() + code.expires_in * 1000;

    const signIn: MicrosoftSignIn = { status: 'waiting', cancelled: false };
    this.signIns.set(config.id, signIn);
    void this.waitForPerson(config, signIn, code, expiresAt, onSignedIn).catch(
      (err: unknown) => {
        fail(signIn, err instanceof Error ? err.message : String(err));
      },
    );
    return {
      userCode: code.user_code,
      verificationUrl: code.verification_uri,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  status(serverId: string): McpSignInCodeStatus {
    const signIn = this.signIns.get(serverId);
    if (!signIn) return { status: 'none' };
    const { status, error } = signIn;
    return { status, ...(error !== undefined && { error }) };
  }

  /** Stops waiting for a code, e.g. because the server was removed. */
  cancel(serverId: string): void {
    const signIn = this.signIns.get(serverId);
    if (signIn) signIn.cancelled = true;
    this.signIns.delete(serverId);
  }

  private async waitForPerson(
    config: McpServerConfig,
    signIn: MicrosoftSignIn,
    code: z.infer<typeof codeSchema>,
    expiresAt: number,
    onSignedIn: () => Promise<void>,
  ): Promise<void> {
    const wait = this.options.wait ?? sleep;
    let interval = code.interval * 1000;
    while (!signIn.cancelled) {
      await wait(interval);
      if (signIn.cancelled) return;
      if (Date.now() >= expiresAt) return fail(signIn, CODE_EXPIRED);
      const result = await this.requestTokens({
        grant_type: DEVICE_GRANT,
        client_id: this.clientId(config),
        device_code: code.device_code,
      }).catch(() => undefined);
      // Aidy may be offline for a moment; the code stays valid.
      if (!result) continue;
      if (result.ok) {
        // It may have been cancelled while Microsoft was answering.
        if (signIn.cancelled) return;
        await this.save(config.id, result.tokens);
        await onSignedIn();
        signIn.status = 'signed_in';
        return;
      }
      switch (result.error.code) {
        case 'authorization_pending':
          break;
        case 'slow_down':
          interval += SLOW_DOWN_MS;
          break;
        case 'authorization_declined':
          return fail(signIn, 'The sign-in was cancelled on Microsoft’s page.');
        case 'expired_token':
          return fail(signIn, CODE_EXPIRED);
        default:
          return fail(signIn, result.error.message);
      }
    }
  }

  /**
   * An access token that works now. `renew` asks for a new one even if the old
   * one shouldn't have run out yet. Throws `McpAuthRequiredError` when the
   * person has to sign in again.
   */
  async accessToken(config: McpServerConfig, renew = false): Promise<string> {
    const data = await this.options.store.load(config.id);
    if (!data?.tokens) throw new McpAuthRequiredError(config.id);
    const { access_token, refresh_token } = data.tokens;
    const expiresAt = data.accessExpiresAt ?? 0;
    if (!renew && Date.now() < expiresAt - RENEW_BEFORE_MS) return access_token;
    if (!refresh_token) throw new McpAuthRequiredError(config.id);

    // Tools run side by side; one renewal is enough for all of them.
    const running = this.renewing.get(config.id);
    if (running) return running;
    const renewal = this.renew(config, refresh_token).finally(() =>
      this.renewing.delete(config.id),
    );
    this.renewing.set(config.id, renewal);
    return renewal;
  }

  private async renew(
    config: McpServerConfig,
    refreshToken: string,
  ): Promise<string> {
    const result = await this.requestTokens({
      grant_type: 'refresh_token',
      client_id: this.clientId(config),
      refresh_token: refreshToken,
      scope: scopesOf(config),
    });
    if (!result.ok) {
      const { code, message } = result.error;
      if (code !== 'invalid_grant' && code !== 'interaction_required') {
        throw new Error(message);
      }
      await this.forgetTokens(config.id, refreshToken);
      throw new McpAuthRequiredError(config.id);
    }
    await this.save(config.id, {
      ...result.tokens,
      refresh_token: result.tokens.refresh_token ?? refreshToken,
    });
    return result.tokens.access_token;
  }

  private async forgetTokens(serverId: string, used: string): Promise<void> {
    const data = await this.options.store.load(serverId);
    // Unless the person signed in again in the meantime.
    if (data?.tokens?.refresh_token !== used) return;
    await this.options.store.save(serverId, { ...data, tokens: undefined });
  }

  private async save(serverId: string, tokens: Tokens): Promise<void> {
    const existing = await this.options.store.load(serverId);
    await this.options.store.save(serverId, {
      ...existing,
      tokens,
      accessExpiresAt: Date.now() + tokens.expires_in * 1000,
    });
  }

  private clientId(config: McpServerConfig): string {
    const id = config.auth?.clientId ?? this.options.sharedClientId;
    if (!id) {
      throw new Error('Add the client ID of a Microsoft app registration');
    }
    return id;
  }

  private async requestTokens(
    params: Record<string, string>,
  ): Promise<
    { ok: true; tokens: Tokens } | { ok: false; error: MicrosoftLoginError }
  > {
    const response = await this.post('token', params);
    if (response.ok) {
      return { ok: true, tokens: tokensSchema.parse(await response.json()) };
    }
    return { ok: false, error: await readError(response) };
  }

  private post(
    path: string,
    params: Record<string, string>,
  ): Promise<Response> {
    return (this.options.fetchFn ?? fetch)(`${LOGIN_URL}/${path}`, {
      method: 'POST',
      body: new URLSearchParams(params),
    });
  }
}

const CODE_EXPIRED = 'The code has expired. Start again to get a new one.';

const scopesOf = (config: McpServerConfig): string =>
  (config.auth?.scopes ?? []).join(' ');

function fail(signIn: MicrosoftSignIn, error: string): void {
  signIn.status = 'failed';
  signIn.error = error;
}

async function readError(response: Response): Promise<MicrosoftLoginError> {
  const parsed = errorSchema.safeParse(
    await response.json().catch(() => undefined),
  );
  if (!parsed.success) {
    const message = `Microsoft answered with an error (${response.status})`;
    return { code: 'unknown', message };
  }
  const { error, error_description } = parsed.data;
  // What follows are ids for Microsoft's support.
  const message =
    error_description?.split(/\r?\n|\s+Trace ID:/)[0]?.trim() || error;
  return { code: error, message };
}

const explain = async (response: Response): Promise<string> =>
  (await readError(response)).message;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    // Waiting for a code must not keep the server from stopping.
    setTimeout(resolve, ms).unref();
  });
