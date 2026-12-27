---
summary: 'Connect external MCP servers, preinstalled servers, secrets, and the CLI import/migrate commands'
read_when:
  - You want to give agents access to external tools via MCP
  - You want to connect Gmail, Google Calendar, Drive or Outlook
title: 'MCP Servers'
---

# MCP Servers

Aidy connects to external [MCP](https://modelcontextprotocol.io) servers via stdio or HTTP transport, giving agents access to whatever tools those servers expose. Configure servers through **Settings → MCP** in the web UI, or the REST API at `POST /api/mcp/servers`.

## Preinstalled servers

These ship preinstalled — reconciled into every install on startup:

| Server              | Transport | Auth                              | Notes                                                                       |
| ------------------- | --------- | --------------------------------- | --------------------------------------------------------------------------- |
| GitHub              | http      | `${GITHUB_PERSONAL_ACCESS_TOKEN}` | PAT with `repo` + `read:user` scopes                                        |
| Sequential Thinking | stdio     | none                              | Step-by-step reasoning                                                      |
| Time                | stdio     | none                              | Time + timezone conversion                                                  |
| Playwright Browser  | stdio     | none                              | Websites, run by Aidy itself; see [Browser](./browser.md)                   |
| Context7 Docs       | http      | optional                          | Free tier works without a key; `${CONTEXT7_API_KEY}` for higher rate limits |
| Brave Search        | stdio     | `${BRAVE_API_KEY}`                | Free tier (~2000 req/month)                                                 |
| Tavily Search       | stdio     | `${TAVILY_API_KEY}`               | Free tier                                                                   |
| Buffer              | http      | `${BUFFER_API_KEY}`               | Social media scheduling, per-account key                                    |

A server whose secret is unset sits in "Awaiting configuration" instead of trying (and failing) to connect.

## Connecting Google

Gmail, Calendar, Drive, Docs, Sheets and Contacts are in **MCP Servers → Browse integrations**. Google wants each installation to have its own OAuth client, so the first one needs a setup of about two minutes. After that, each Google app only needs a sign-in.

1. Press **Connect** on any Google app. Aidy shows the steps and the address to give to Google.
2. Google's setup page creates the client and turns on the APIs in one form. Do it with the Google account you want to connect.
3. Paste the client ID and secret into Aidy, tick the apps your agents may use, and sign in once for all of them.

A client made this way works right away, without a review by Google and without the "unverified app" warning, but only for the Google account that made it. If other people need to sign in with theirs, [create the client by hand](https://developers.google.com/workspace/guides/configure-mcp-servers) and paste its ID and secret instead. A work account may not be allowed to create one; ask its administrator.

**If you open Aidy by IP address or a local name**, Google won't send you back to it. The sign-in then ends on a page at `http://localhost` that can't be opened. Copy its whole address into the window Aidy shows, and the sign-in is finished.

Google asks you to confirm some actions itself, such as sending an email or inviting guests, even if the agent may act without asking. Its question appears where Aidy's own do: above the message box, under **Approvals**, or [on WhatsApp](./assistant.md#approving-from-whatsapp). Aidy never answers it for you. For something routine, pick one of Google's "always" answers. An automation that runs into the question doesn't do the action until you answer.

## Connecting Outlook

Outlook gives agents your Microsoft email and calendar, for work, school and personal accounts. To sign in, press **Connect**, open Microsoft's page and type the code that Aidy shows. This works at any address you use for Aidy.

Aidy signs in through an app registered with Microsoft. You only register it once, and it has no secret:

1. In [Microsoft's app registrations](https://go.microsoft.com/fwlink/?linkid=2083908), choose **New registration**. Under **Supported account types**, choose any tenant and personal Microsoft accounts. Leave the redirect address empty.
2. Open **Authentication**, set **Allow public client flows** to **Yes** and save.
3. Paste the **Application (client) ID** into Aidy.

To skip this step for everybody on your installation, set `AIDY_MICROSOFT_CLIENT_ID` to that ID and restart Aidy.

If a work account can't sign in, its administrator may have to approve the app or allow signing in with a code.

## When a connector asks first

An agent asks before a connector call that sends, pays, publishes, changes or deletes something. The card shows the service, the action and its arguments, and approving it runs exactly that call. Looking things up doesn't ask. Neither does creating a draft.

Aidy decides from the tool's name:

- A name that says it changes something (`send_message`, `create_event`, `droplet-delete`) asks, even if the server marks the tool as read-only.
- A name that says it looks something up (`list_events`, `search_threads`) runs.
- Anything else runs only if the server marks it as read-only. Otherwise it asks.

The preinstalled Sequential Thinking, Time, Context7, Brave Search and Tavily servers never ask.

**Always allow** isn't offered for tools that move money or delete things, nor for tools that can do anything the service can, such as Stripe's `stripe_api_write` or a tool that runs SQL.

In a customer's WhatsApp chat the question goes to you, and you can [answer from WhatsApp](./assistant.md#approving-from-whatsapp). For something routine, such as a booking agent creating calendar events, answer "always" the first time.

Pulses, tasks and workflows don't ask unless you set **In background runs** to **Ask me by message** or **Block** on the agent's page. See [Approving risky actions](./agents.md#approving-risky-actions).

## Setting API keys

A server that needs a secret references it as `${VAR_NAME}` in its `headers` (http transport) or `env` (stdio transport). On the MCP page, a server missing one shows an **Awaiting configuration** banner with a plain "paste your API key" field for each `${VAR_NAME}` it needs — paste the key and save. Aidy encrypts it at rest (AES-256-GCM) and resolves it into the placeholder at connection time; the server's own `env`/`headers` config is never edited, so there's nothing to break and future updates to a preinstalled server's definition still apply.

For self-hosted/ops deployments that want a secret out of the config file entirely, set the real environment variable before starting the server instead — it takes priority over a pasted key if both are set:

```bash
export GITHUB_PERSONAL_ACCESS_TOKEN=ghp_…
aidy start
```

## Adding your own server

Add an entry via the UI or the API, specifying:

- `id`, optional `name`
- `transport`: `stdio` or `http`
- For `stdio`: `command`, `args`, optional `env`
- For `http`: `url`, optional `headers`

## Migrating secrets to encrypted storage

If you have older MCP server entries with plaintext inline secrets, encrypt them at rest:

```bash
aidy mcp migrate-secrets --dry-run   # preview what would change
aidy mcp migrate-secrets             # actually re-encrypt
```

## Importing servers in bulk

```bash
aidy mcp import servers.json     # from a file
cat servers.json | aidy mcp import   # from stdin
```

## Related

- [Addons](./addons/README.md) — an addon's own permission for MCP access is granted indirectly through whatever agent it's allowed to invoke, not declared directly
