# Connector approvals and approving from WhatsApp

Status: built, 2026-12-27. Steps 0 and 1 were pull requests of their own (#618,
#619); steps 2 to 5 are in #620. What changed while building is under
[Changes to the plan](#changes-to-the-plan).

## Goal

1. An agent asks before a connector (MCP) call that sends, pays, publishes,
   changes or deletes something.
2. The owner can answer from WhatsApp, including when a customer's chat caused
   the request.
3. What runs is exactly what the owner was shown, once.

## What happened before

| Situation                                                             | Before                                                            | Where                                                                                                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Connector call (Gmail send, Stripe refund)                            | Never asks                                                        | `classifyToolCall` in `apps/server/src/tools/approval-policy.ts` returns `allow` for every MCP tool except browser ones |
| Shell, delete, push or browser action from a WhatsApp or Discord chat | Runs without asking                                               | Channel messages don't set `attended`; the unattended default is `allow`                                                |
| Agent in a web chat hands work to another agent                       | The other agent's risky calls run without asking                  | `dispatchAgent` in `apps/server/src/sessions/service.ts` doesn't pass `attended` on                                     |
| Approved call                                                         | The model has to repeat it with identical arguments               | `ApprovalGrants.consume` compares every argument                                                                        |
| Workflow approval step                                                | WhatsApp alert says "Open it in Aidy"                             | `AssistantService.onWorkflowEvent`                                                                                      |
| `workflow_approval_resolve` tool                                      | The model reports the decision; nothing checks who is in the chat | `apps/server/src/tools/workflows/approvals.ts`                                                                          |

The "identical arguments" rule works for a short shell command. It will not
work for an email: the model rewords the body on the second try, the arguments
no longer match, and it asks again. Step 1 fixes this and has to come before
connectors are useful behind approval.

## Starting point

Step 0 adds a manual/auto switch per chat and "Always allow" rules per agent.
This plan uses those rules, so **it is merged first**.

## Design

### Who is driving the run

The yes/no `attended` flag isn't enough. The server works out one of four
drivers for each run. It is never taken from the model or the message.

| Driver          | Meaning                               | Default for a risky call                            |
| --------------- | ------------------------------------- | --------------------------------------------------- |
| `web`           | Someone in the web chat               | Ask on a card (as today)                            |
| `owner_chat`    | The owner, in their own WhatsApp chat | Ask in that chat                                    |
| `customer_chat` | Anyone else on a channel              | Ask the owner; refuse if the owner can't be reached |
| `automation`    | Pulse, task, workflow, REST API       | Allow (as today); can be set to `ask` or `deny`     |

- A run started by another agent (`agents_invoke`, `agents_parallel`,
  `sessions_send`) inherits the driver of the run that started it.
- In a customer chat, creating or starting automations also asks
  (`tasks_create`, `workflow_execute`, `workflow_trigger_create`,
  `pulses_create`, `task_schedules_create`). Otherwise a customer could get an
  action done through a task that never asks.
- `workflow_approval_resolve` is refused in customer chats and automations.

### Which connector calls ask

Checked in order; the first match wins. Unknown tools ask.

1. Browser tools: unchanged.
2. A short list of lookup-only servers we ship (Sequential Thinking, Time,
   Context7, Brave Search, Tavily): allow.
3. The tool's name has an action verb (send, create, update, delete, pay,
   refund, publish, execute…): ask, even if the server says it is read-only.
   The verb can be anywhere, since some services put it last
   (`droplet-delete`). Creating a draft is the exception and doesn't ask.
4. The name has a lookup verb (get, list, search, read, find…): allow.
5. The server marks it `readOnlyHint: true`: allow.
6. Anything else: ask.

The MCP hints are optional and come from the server itself, so they can relax
the rule for unclear names but not override an obvious action.

"Always allow" works per tool (`gmail::send_message`). It isn't offered for
paying, refunding, transferring or deleting, nor for tools that can do anything
the service can: Stripe has no refund tool, only `stripe_api_write`.

### Holding a call

- The held call is stored in the database with its full arguments, so it
  survives a restart. Today it lives in memory for 15 minutes.
- **Web chat:** the run pauses on the card, as today.
- **Owner's WhatsApp chat:** the run pauses and the question is the reply.
- **Customer chats, and automations set to `ask`:** the run doesn't pause. The
  tool answers "held for the owner; tell the person you'll get back to them,
  and don't say it's done". The agent then replies in the customer's language
  instead of going silent.
- **On approval:** the server runs the stored call itself, adds the call and
  its result to the conversation, and starts a follow-up run. The reply goes
  back to the chat it came from.
- **On rejection:** the follow-up run gets the "no" and any reason given.
- A call is marked as used before it runs, so it can't run twice.
- Requests from WhatsApp expire after 24 hours, with at most 5 waiting per
  conversation.
- Browser actions keep the 10-minute window. A stored click is useless once
  the page has changed.

### What the owner sees

```
🔐 Support wants to use Gmail: send email
Asked for by: customer +52 55 1234 5678

> to: ana@example.com
> subject: Your quote
> body: Hi Ana, here is the quote we talked about… (+840 characters)

Reply "yes 42", "no 42", or "always 42".
```

- Accepted answers: yes / sí / si / ok, no, always / siempre, plus the code.
  Text after "no 42" is passed on as the reason.
- The code can be left out only if one request is waiting **and** it was the
  last thing Aidy sent to that chat. That way a "sí" meant for something else
  can't approve anything.
- Any other message goes to the agent as normal chat.
- Quiet hours apply, unless the owner started the request.

### Safety rules

- Only the server reads the answer. No tool lets a model approve a held call.
- The answer must come from the owner's number in a direct chat. The current
  `isOwner` also matches on the chat, which would let anyone in a shared
  Discord channel approve, so this needs its own stricter check on the sender.
- This check runs before the channel allowlist, so an owner who isn't on the
  list can still answer.
- Arguments may contain text written by a customer. They are shown quoted, on
  single lines, below the server's own wording.
- Cut-off arguments always say how much is hidden.

## Changes to the plan

- **Two lists of "always" rules.** `allow` covers the owner's own chats and
  automations, and `customerAllow` covers customer chats. With one list, a rule
  the owner added in the web chat would have let a stranger trigger the action.
- **The table is called `approval_requests`**, since it also holds workflow
  steps, so that they can be answered by number.
- **Numbers start at 101** and are never reused. With one or two digits, a
  "no 2, please" in a chat could be taken for an answer.
- **The whole message has to be the answer.** "yes 101 but change the subject"
  goes to the agent.
- **Reminders and follow-ups** in a customer's chat count as that chat, not as
  automations, or a customer could have an action done "in five minutes".
- **An agent can't imitate the question.** In messages to the owner, the number
  of a waiting request is taken out of phrases like "reply yes 101".
- **Helper agents:** a request from an agent working for a web chat shows in
  that chat and isn't sent by message.
- **Discord direct messages** can be used to answer, since only the owner can
  write in that chat. Servers and groups can't.
- **Quiet hours:** questions wait in the database and are sent when they end.

## Steps

In this order.

### 0. Merge the approval modes work

The manual/auto switch and the "Always allow" rules.

### 1. Approved calls run exactly as shown

- `approval-policy.ts`: `resolve` returns the stored arguments.
- `sessions/service.ts`: on approval of a single-call request, run the stored
  call and record it before the first model turn. The automatic code check
  already records a call this way.
- Card text: drop "the agent repeats the action".
- Browser clicks and typing are the exception: approving still opens the
  10-minute window, and the model looks at the page again.

**Done when** approving a call runs it once with the arguments on the card,
even if the model would have worded them differently.

### 2. Connector calls ask

- `shared-types/src/tool-approval.ts`: types for hints and drivers.
- New `tools/connector-policy.ts`: the rules above and a readable summary.
- `approval-policy.ts`: use them, and "Always allow" for connectors.
- Not used: `destructiveHint`. Servers set it on routine updates too, so it
  would hide "Always allow" where it is needed most.
- `AgentsPage.tsx`, `ApprovalModeToggle.tsx`: mention connectors.

**Done when** sending a Gmail from the web chat shows a card with recipient,
subject and body, and searching Gmail doesn't ask.

### 3. Drivers, and stored requests

- `sessions/types.ts`, `sessions/service.ts`: replace the `attended` checks in
  the gate with the driver, and inherit it in `dispatchAgent` and
  `tools/sessions/send.ts`.
- `packages/db`: `approval_requests` table, migration `0024`, for both SQLite and
  Postgres.
- `agents/schema.ts`, `packages/config`: `ask` as an option for automations.

**Done when** a customer's WhatsApp message can't cause a shell command or a
connector action, directly or through another agent or a task.

### 4. Ask and answer on WhatsApp

- New `apps/server/src/approvals/`: a service (hold, ask, resolve, expire), a
  parser for answers, and the message text.
- `channels/message-handler.ts`: check for an answer before the allowlist, the
  workflow triggers and the agent. Channels also pass whether the chat is
  direct.
- Follow-up runs use the same approach as `continueRun` in
  `sessions/run-resume.ts`, so an open web tab shows them live.

**Done when** a customer asks for something that needs an email, the owner gets
the question, answers "sí 42", the email goes out once, and the customer is
told. A restart between question and answer changes nothing.

### 5. Workflow approval steps and a web list

- `AssistantService.onWorkflowEvent`: send a code, and accept the same answers
  through `TaskService.resolveApproval`, recorded as the owner.
- Web: one list of everything waiting, so it can be answered from either place.
  The first answer wins.
- Docs: `assistant.md`, `channels.md`, `mcp-servers.md`, `agents.md`.

## Tests

- Classification: a table of real tool names, each marked ask or allow. It
  covers Gmail, Calendar, Drive, Stripe, monday.com, Canva, Notion, GitHub and
  DigitalOcean; the other gallery integrations are still to be added.
- Answers: accents, capitals, missing code with one and with two waiting, a
  wrong code, an expired one, and "sí" as ordinary conversation.
- Security: a customer sending "yes 42", a customer pasting the web card's
  answer text, the owner in a group chat, delegation, and creating a task.
- Once only: two quick answers, and WhatsApp and web at the same moment.
- Restart: a request held before a restart can be approved after it.

## Effect on existing installs

- Agents on WhatsApp or Discord that use connectors will start asking the owner,
  or refuse if no owner is set up. A booking agent asks the first time it
  creates an event; "always" settles it for that tool.
- Pulses, tasks and workflows keep running without asking.
- The release notes need to say both, and Settings → Assistant should warn when
  a channel is connected but the owner's number isn't set.

## Not included

- Answers from a Discord server, until the owner can be identified by user
  rather than by channel.
- Spending limits ("allow refunds under $20").
- WhatsApp buttons and reactions as answers.
- Pausing a workflow step mid-run until a held call is approved. Use an approval
  step for that.

## Decisions

1. **Pulses, tasks and workflows** keep running connector actions without
   asking, since the owner set them up and asking would stall automations that
   work today. Each agent can be switched to `ask`.
2. **Customer chats** ask the owner, with "always" for the routine ones.
