---
summary: 'Connect Aidy to messaging channels so agents can receive and reply to real conversations'
read_when:
  - You want to connect WhatsApp or Discord to Aidy
  - You need to understand how channel routing, allowlists, and authentication work
  - You are setting up inbound message handling and outbound reply delivery
title: 'Channels'
---

# Channels

Channels let Aidy agents receive and reply to real conversations on messaging platforms. Instead of only using the web UI, you can connect a channel so messages from WhatsApp, Discord, or other platforms create or resume sessions and trigger agent responses.

People can write, send a voice note, a photo or a file, and get files back. Agents can also write first, for a reminder or a daily summary.

## How channels work in Aidy

Each channel is configured through the plugin-style channel API. The core knows only about channel capabilities and transport-neutral events — channel-specific logic lives inside each channel implementation.

When a channel receives a message:

1. The channel plugin normalizes it to a core message envelope
2. Aidy finds or creates the session associated with that sender
3. The message is submitted to the agent
4. The agent's response is sent back through the same channel

Each chat is answered one turn at a time. Messages that arrive while the agent is working are answered together in the next turn.

## Supported channels

- **WhatsApp** — connected via the Baileys library, which links to WhatsApp Web through a QR code scan. No Meta Business account required.
- **Discord** — connected with a bot token, no QR flow.

Both are built on the same plugin interface, so adding another channel doesn't require touching core session logic.

## Connecting WhatsApp

### Step 1: Configure the channel

Add a channel entry to your `aidy.json` config:

```json
{
  "channels": [
    {
      "type": "whatsapp",
      "id": "my-whatsapp",
      "agentId": "default",
      "allowlist": ["15551234567"],
      "enabled": true,
      "stripThinking": true
    }
  ]
}
```

Fields:

- `type` — always `"whatsapp"` for now
- `id` — a unique name you choose for this channel instance
- `agentId` — which agent to use for this channel's conversations
- `allowlist` — optional list of phone numbers that are allowed to message. Empty or omitted means everyone can interact
- `enabled` — set to `true` to start the connection on server boot
- `stripThinking` — strip `<think>...</think>` reasoning blocks from replies (default `true`); see [Stripping reasoning/thinking from replies](#stripping-reasoningthinking-from-replies)

### Step 2: Scan the QR code

Start the server and navigate to the Channels page in the web UI. You will see a QR code displayed. Scan it with the WhatsApp app on your phone (Settings > Linked Devices > Link a Device).

Once connected, the status changes from QR to Connected.

### Step 3: Test it

Send a message from the allowed phone number to your WhatsApp number. Aidy will create a session, forward the message to the agent, and reply with the agent's response.

## Connecting Discord

Add a channel entry to your `aidy.json` config:

```json
{
  "channels": [
    {
      "type": "discord",
      "id": "my-discord",
      "agentId": "default",
      "botToken": { "kind": "env", "value": "DISCORD_BOT_TOKEN" },
      "dmAllowlist": ["123456789012345678"],
      "channelAllowlist": ["987654321098765432"],
      "respondToMentions": true,
      "enabled": true,
      "stripThinking": true
    }
  ]
}
```

Fields:

- `botToken` — a Discord bot token, either an env var reference (`{ "kind": "env", "value": "VAR_NAME" }`) or inline (encrypted at rest)
- `dmAllowlist` — Discord user IDs allowed to DM the bot; empty or omitted means any DM is accepted
- `channelAllowlist` — server channel IDs where the bot responds to every message
- `respondToMentions` — when `true` (the default), the bot also replies in any server channel when it's @-mentioned, even if that channel isn't in `channelAllowlist`
- `stripThinking` — strip `<think>...</think>` reasoning blocks from replies (default `true`); see [Stripping reasoning/thinking from replies](#stripping-reasoningthinking-from-replies)

No QR step — once the bot token is valid, the channel connects on server boot (or when you hit Connect in the web UI).

## Channel status

Each channel has a runtime status:

- `disconnected` — not connected, waiting for QR or manual connect
- `qr` — waiting for QR code scan
- `connected` — active and receiving messages
- `error` — something went wrong; check server logs

You can monitor status through the web UI or the REST API.

## Allowlist

The allowlist restricts which phone numbers can trigger agent responses. If a message comes from a number not on the allowlist, it is silently ignored.

Leave the allowlist empty (or omit it) to allow anyone to interact.

You don't need to be on it yourself to [approve actions](./assistant.md#approving-from-whatsapp) from WhatsApp.

## Actions in customer chats

When someone other than you asks for something risky, such as sending an email or creating an event, the agent doesn't do it right away: Aidy asks you first, and the person is told that you will confirm. Set your number in **Settings → Assistant**, or these actions are refused. See [Approving from WhatsApp](./assistant.md#approving-from-whatsapp).

## Photos, voice notes and files

This works on WhatsApp and Discord.

| What they send                                        | What the agent gets                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Photo**, with or without a caption                  | The photo, if its model can see images (up to 5 MB)                                                    |
| **Voice note** or other recording                     | What was said, as text (up to 10 minutes)                                                              |
| **PDF** or text file (CSV, XML, JSON, Markdown)       | Its text, up to about 30,000 characters. A scan has no text, so the agent asks for a photo of the page |
| **Location** or contact card                          | The address or number as text                                                                          |
| **Video**, Word, Excel or other file, view-once photo | A note of what was sent, so the agent can ask for a photo, a PDF or a description instead              |

Stickers, reactions, status updates and posts of WhatsApp Channels you follow are ignored. Everything that was received shows in the web chat too, and agents can pass it on, for example to send you a customer's payment receipt.

Photos sent together, and a question that follows right after, get one reply. For that the agent waits a few seconds after a photo or file.

Files can be up to 25 MB, and one chat can send up to 200 MB a day. Nothing is downloaded from people who aren't on the allowlist. A message that starts a workflow passes on only its text; the files are not kept.

### Voice notes

A provider you already connected turns voice notes into text. Aidy picks the first of OpenAI, Groq, OpenRouter and Gemini that is connected, and tries the next one if it fails. The recording is sent to that provider and billed by it. Choose another one, or turn it off, in **Settings → Assistant → Voice notes**. If there is none, the agent asks the person to write instead.

Any other server with OpenAI's `/audio/transcriptions` endpoint works too, if you add it as a [custom provider](./providers.md#custom-providers) and name it with its model in `aidy.json`:

```json
{
  "transcription": {
    "provider": "my-whisper-server",
    "model": "whisper-large-v3"
  }
}
```

A "yes" to an [approval question](./assistant.md#approving-from-whatsapp) only counts when it is written, since a voice note can be misheard.

### Sending files back

Agents with the `media_share` tool can send images, audio, video and PDFs from their workspace along with a reply. In a customer's chat, Aidy [asks you first](./assistant.md#approving-from-whatsapp) and shows you the file.

## Stripping reasoning/thinking from replies

Some models emit extended reasoning before their final answer. It shows up in one of two shapes:

- **A separate field** — providers like DeepSeek and MiniMax stream reasoning into its own `reasoning_content`, kept apart from the reply text throughout. Channels only ever read the reply text, so this is never sent to a channel in the first place — nothing to strip.
- **Inline in the reply text** — some models/routing paths (e.g. a raw reasoning model behind a generic OpenAI-compatible endpoint) instead wrap their reasoning in a literal `<think>...</think>` block right inside the reply.

`stripThinking` (default `true` for every channel type) removes that inline block before the reply is sent, so a chat like Discord or WhatsApp only ever sees the final answer. Set it to `false` on a channel if you want the raw `<think>...</think>` block included in replies there.

This applies uniformly to every channel — adding a new channel type picks up the same field and behavior automatically.

## Session routing

Sessions are keyed by channel and sender. A message from `15551234567` on your WhatsApp channel creates a session titled `whatsapp:my-whatsapp:15551234567`. If that sender messages again, the same session is resumed.

This means each sender has a continuous conversation history even if the server restarts between messages.

## Starting workflows from messages

A message can also start a [workflow](./tasks.md#triggers-starting-a-workflow-by-itself) instead of going to the chat agent — for example "any message starting with _quote_ runs the Quotes workflow". Add a **message trigger** from the workflow's Triggers panel. The allowlist above still applies first. The sender gets an immediate reply, and the workflow's result is sent back to the same chat when it finishes.

## Sending messages from agents and workflows

The built-in `channel_send` tool lets an agent message someone outside the current conversation — for example a workflow sending you a daily summary, or reminding a customer of an appointment. It takes a channel id, who to send to (a WhatsApp phone number with country code, or a Discord channel id), the text and optionally a file. Enable it on the agents that should be allowed to send.

## Follow-ups and messages to you

Each WhatsApp/Discord conversation remembers which chat it came from, so an agent can schedule a follow-up ("I'll check tomorrow whether it arrived") that is sent back to that chat later. Set your own number in Settings → Assistant and agents also know when they're talking to you rather than a customer, and can send you briefings and alerts. See [Assistant](./assistant.md).

## Multiple channels

You can run multiple channel instances at the same time. Each instance is independent — it has its own auth state, configuration, and session routing. You could connect two different WhatsApp numbers, or combine WhatsApp and Discord on the same server.

## Adding a new channel

New channels are added by implementing the `IChannel` interface. No changes to the core session logic, registry, or routing are required — just add a new class and a new config discriminant.

## Intended outcome

After reading this, you should be able to configure a WhatsApp channel, scan the QR code, and confirm that inbound messages are creating sessions and receiving agent replies.
