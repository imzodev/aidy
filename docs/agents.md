---
summary: 'How agents work in Aidy — dispatch, providers, sessions, and streaming'
read_when:
  - You want to understand how Aidy runs AI agents
  - You are setting up your first agent or choosing a model provider
  - You want to know how to send messages and get streaming responses
title: 'Agents'
---

# Agents

An agent in Aidy is a language model-powered process that runs inside a session. Agents receive messages, produce responses, and can be connected to channels so they reply to real conversations automatically.

## How agents relate to sessions

Sessions are the conversation container. An agent is the runtime that powers a session.

When you send a message to a session, Aidy dispatches an agent run — the agent reads the message history, generates a response, and the response is appended to the transcript.

You can have multiple sessions, each using the same or a different agent configuration. The agent is selected per-session or per-dispatch, not globally.

## Provider adapters

Aidy is provider-agnostic. It talks to AI providers through typed adapter contracts, so you can swap models or providers without changing session logic.

Supported provider patterns:

- OpenAI-compatible API endpoints
- Anthropic API
- Local models via llama.cpp or similar

Each provider adapter handles:

- credential management
- request construction
- streaming response parsing
- error normalization

## Sending a message

You can send a message to a session through the web UI or the REST API:

```
POST /api/sessions/:sessionId/messages
{ "role": "user", "content": "your message here" }
```

The API returns immediately. For streaming responses, subscribe to the session's event stream — tokens arrive in real time as they are generated.

## Streaming responses

Aidy streams agent output token by token over a WebSocket connection. This lets you display responses as they are generated, just like ChatGPT — it's how the web UI itself renders every reply.

To receive streaming events:

1. Open a WebSocket connection to the server
2. Subscribe to `run.delta` events for token deltas
3. Subscribe to `run.completed` events when the agent finishes

The stream delivers plain text tokens. The UI is responsible for rendering them as they arrive.

## Dispatch modes

### Interactive dispatch

You send a message and wait for the agent to respond. The session is ongoing — the full transcript is available to the agent on every turn. Use this for chatbots, operator conversations, and channel-bound replies.

### Isolated dispatch

The agent runs without an ongoing session context. The job scheduler uses this mode to execute background tasks, cron jobs, and webhook-triggered workflows. Results are delivered to a session, a channel, or a webhook endpoint.

## Agent configuration

Each session or dispatch call can specify:

- `agentId` — which agent profile to use (determines the system prompt and provider)
- `model` — optionally override the model for this run
- `temperature` — control response randomness
- `maxTokens` — cap response length
- `reasoningEffort` — how hard the model thinks (see below)

## Thinking effort

How hard the model thinks before answering: **Auto** (the model's own default), **Off**, **Low**, **Medium**, **High** or **Max**.

- **Per agent:** the agent's detail panel on the Agents page has a **Thinking** setting (`reasoningEffort` in the agent's config). Pulses, reminders and workflows run with it too.
- **Per conversation:** the brain button next to the agent picker in the chat overrides it for that conversation (remembered in the browser). On mobile it's icon-only.

Only models whose thinking control is documented show the setting, and each shows only the levels it accepts. A level the model lacks moves to the closest one (DeepSeek has no Medium, so it uses High). Other models get nothing sent, so a parameter they'd reject can never break a chat.

| Models | What is sent |
| --- | --- |
| DeepSeek V4, `deepseek-reasoner` (direct or through a gateway such as OpenCode Go) | `thinking.type` (`disabled` for Off) + `reasoning_effort` (`low` / `high` / `max`) |
| OpenAI o-series | `reasoning_effort` (`low` / `medium` / `high`) |
| MiniMax M3.1 Flash | `reasoning_effort` (`low` / `medium` / `high` / `max`). It always thinks, so there is no Off; Off moves to Low. Requests also carry `reasoning_split: true` |
| Gemini 2.5 | `thinkingConfig.thinkingBudget` (0 for Off on Flash; Pro can't turn thinking off) |
| Gemini 3 | `thinkingConfig.thinkingLevel` (`low` / `high`) |
| Claude 4.6+ and 5.x | `output_config.effort`. Thinking itself isn't turned on yet, so this tunes depth and token spend |

Other families (MiMo, GLM, Kimi, Qwen, older MiniMax models) are left out until their parameters are confirmed; they're added in `REASONING_MODEL_RULES` (`packages/shared-types/src/reasoning.ts`).

## Approving risky actions

Some tools act outside the chat, so Aidy asks before they run: shell commands (`exec_run`), deleting files (`workspace_delete`), pushing to git (`git_push`), sending through a channel (`channel_send`), sending a file to a customer (`media_share` in their chat), code checks, clicking or typing in the browser, and [connector actions](./mcp-servers.md#when-a-connector-asks-first) such as sending an email or issuing a refund. The chat shows a card with what would run and the buttons **Allow**, **Always allow …** and **Deny**.

- **Allow** runs exactly the call on the card, once. For the browser it covers clicking and typing for about 10 minutes, and for code checks the same commands for the rest of the chat.
- **Always allow** saves a rule for that agent, and the button says exactly what it covers. A rule like `pnpm test *` covers commands that start with those words, but not ones that chain, pipe or redirect. Commands such as `rm`, `ssh` or `git push` only get a rule for the exact command. Connector rules cover one tool, such as Gmail's "send message", with any arguments. Browser tools that run code or upload files, connector tools that pay, refund, transfer or delete, and channel messages with a file, never get one.
- **Rules apply to every run of the agent**, including background runs, not only the chat where you added them. The exception is chats with customers, which have rules of their own: a rule you add while working in your own chat doesn't let a customer trigger the same action. Both lists are on the agent's page (**Always allowed** and **Always allowed for customers**); click the × to be asked again.
- **Auto** (the lightning button in the message box) runs risky tools without asking in that chat. It overrides the agent's setting until you reload the page.

What happens depends on who the agent is working for:

| Where                                      | A risky action…                                                                                                                                |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Web chat                                   | asks on a card, unless **Risky tools in chat** is set to run without asking or the chat is on **Auto**                                          |
| Your own WhatsApp chat or Discord DM       | asks [in that chat](./assistant.md#approving-from-whatsapp), unless **Risky tools in chat** is set to run without asking                        |
| A customer's chat, or any group or channel | always asks you by message; the customer is told you will confirm. Refused if Aidy can't reach you, or if **In background runs** is **Block**   |
| Pulses, tasks and workflows                | follows **In background runs**: **Run** (the default), **Ask me by message**, or **Block**                                                      |

- An agent that gets its work from another agent follows the rules of the chat where the work began. If that is a web chat, its request shows above the message box there.
- In a customer's chat, creating or starting tasks, workflows, pulses and schedules, and changing agents, skills or addons, also asks. Otherwise a customer could have an action done by an automation that doesn't ask.
- Cloning a repository (`git_clone`) asks every time in a customer's chat, because it can reach your private repositories.
- Everything that is waiting is under **Approvals** in the sidebar, which appears when there is something to answer. You can answer there or by message; the first answer counts.

The same settings are in the agent's config as `toolApproval`, and in `PATCH /api/agents/:id/tool-approval`:

```json
{
  "toolApproval": {
    "attended": "ask",
    "unattended": "ask",
    "allow": ["exec_run(pnpm test *)", "git_push"],
    "customerAllow": ["google-calendar::create_event"]
  }
}
```

`unattended` is `allow` (the default), `ask` or `deny`. The waiting requests are at `GET /api/approvals/requests` and are answered with `POST /api/approvals/requests/:id/answer` (`{ "decision": "yes" | "no" | "always", "note"?: "…" }`). Both need an admin token.

## Changing an agent's model

On the Agents page, the model line in an agent's detail is a picker listing every enabled model of every enabled provider (the same list as the New Agent dialog). A model that is no longer available stays visible as "(unavailable)". The change is saved through `PATCH /api/agents/:id/model`, which only accepts an enabled model of a configured, enabled provider.

## Agent appearance

Every agent has a small 3D character, shown in the chat header, the agent picker, the Agents list and the streaming row. It reacts to what the agent is doing: idle, thinking, talking, working (running tools), happy after a run, sad on errors. It falls back to the agent's emoji when WebGL isn't available, and honours reduced motion.

- **Built-in character:** choose one of 8 preset looks, or tune the body shape, eyes, accessory and color in the **Appearance** editor on the Agents page, with a live preview. Agents without a saved look get a stable default derived from their id.
- **Custom model:** upload your own `.glb` (glTF 2.0, up to 10 MB) from the same editor. It is stored under `AIDY_HOME/avatars` and served by `PUT` / `GET` / `DELETE /api/agents/:id/avatar`. The model is auto-fitted; animation clips named `idle`, `think`, `talk`, `work`, `happy` and `sad` play with the matching mood, otherwise moods become procedural body language. A model that fails to load falls back to the built-in character.
- **By the agent itself:** the always-on `agent_set_appearance` tool lets an agent change only its own look. The Agent Identity step of onboarding uses it to offer a few looks and save your pick.

## Skills

Skills are reusable system-prompt fragments attached to agents. They let you give an agent persistent instructions without modifying the core prompt.

Bundled skills are seeded automatically from `config/skills/` on first startup. Custom skills live in `AIDY_HOME/skills/` and override bundled skills of the same name.

To create a custom skill, add a directory with a `SKILL.md` file:

```
.aidy/skills/my-skill/SKILL.md
```

The file needs YAML frontmatter with `name`, `description`, and `version`, followed by the skill instructions.

## Monitoring runs

You can monitor active runs through the web UI or the instance registry. Each run records:

- start and end timestamps
- token usage
- model and provider
- status (running, complete, failed)

Run history is persisted so you can review past agent activity even after the server restarts.

## Intended outcome

After reading this, you should understand how agents are dispatched, how streaming works, and how to configure an agent for a session or a scheduled job.
