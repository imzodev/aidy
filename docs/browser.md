---
summary: 'The browser agents use: watching it live, taking over, sign-ins, and installing it'
read_when:
  - You want an agent to use websites
  - An agent asks you to sign in somewhere, or a page needs you
  - The browser doesn't start
title: 'Browser'
---

# Browser

Agents can use websites the way you do: open pages, click, fill in forms and download files. The browser runs inside Aidy. You can watch it live and take over whenever a page needs you.

To let an agent use it, open **Agents**, choose the agent, and turn on **Playwright Browser** under its MCP servers. The first time, Aidy downloads Chromium, unless the installer already did.

## Watching and taking over

The **Browser** page lists the agents that can browse, what they have open, and who is waiting for you. In a chat, the globe button above the conversation opens the browser that chat is using.

You see the page live. Press **Take over** to use it yourself: click, scroll, type, paste, switch tabs and open addresses. The agent waits meanwhile. Press **Hand back** and it goes on from the page you left. On a phone, the page is made to fit your screen until you hand it back.

If you close the window while you're in control, for example to look up a code, the browser stays yours for 3 minutes. After 15 minutes in which you do nothing, the agent gets it back.

You can't pick a file from your own computer in the live view. Put it in the agent's [workspace](./workspace.md) and the agent can upload it.

## When an agent needs you

An agent can ask you to do a step it can't or shouldn't do itself, such as signing in, typing a code, solving a CAPTCHA or paying. The request appears above the message box and under **Approvals**, with a button that opens the browser on the right page. Press **I'm done** when you've finished, and the agent goes on by itself.

If the agent works in a WhatsApp chat or in the background, you're asked [on WhatsApp](./assistant.md#approving-from-whatsapp):

```text
🖐 Support needs you in its browser
Asked for by: customer +5215512345678

> Sign in to the shop
> https://shop.example/login

Open Aidy → Browser and press "Take over".
Reply "yes 101" when you are done, or "no 101" if you won't do it.
```

Nothing can wait for you in a private chat. There the agent tells you what to do, and you write to it when you're done.

## Sign-ins

Each agent has a browser of its own that stays signed in, also after a restart. Two agents never share sign-ins. Chats with the same agent do, but each chat has its own tabs.

**Chats with customers get a clean browser**, one per chat, without any of the agent's sign-ins. Otherwise a stranger could have the agent open whatever you're signed in to. If you sign in there because the agent asked you to, that sign-in is usable in that chat until its browser closes. Private chats get a clean browser too, and what they download is deleted when it closes.

**Passwords you type** in a password field are hidden from the agent when it reads the page. Codes and anything you type in other fields are not.

To sign an agent out of everything, press the sign-out button next to it on the **Browser** page. This deletes its cookies and history. Deleting an agent does the same.

Sign-ins are stored in `~/.aidy/browsers` and aren't part of a [backup](./backups.md), so sign in again after moving to another server. Only people with full access to Aidy can see or use the browsers.

## Your own network

An agent working for you can open pages in your network, such as your router or an app you're building on `localhost`.

**In a chat with a customer it can't.** Addresses of the machine Aidy runs on and of its network are blocked there, also when a public page or link leads to them. Otherwise a stranger could have the agent read things that only you can reach. The same goes for the agents' `web_fetch` tool, in every chat.

The address where cloud providers hand out a server's own credentials (`169.254.169.254`) is blocked for everyone.

## What asks first

Opening and reading pages doesn't ask. Clicking and typing ask once and are then allowed for about 10 minutes, and running code in a page or uploading a file asks every time. See [Approving risky actions](./agents.md#approving-risky-actions).

## Good to know

- **Downloads** go to the `browser` folder of the agent's workspace.
- **Closing**: a browser closes after 20 minutes without use, or 2 hours if the agent is waiting for you. Sign-ins are kept.
- **Memory**: an open browser takes a few hundred megabytes. At most 5 agents' own browsers are open at a time, and the one that was unused the longest makes room for the next.
- **Some sites block automated browsers**, and may show a CAPTCHA or refuse to sign you in. Aidy doesn't pretend to be something else.

## Installing it

The installer downloads Chromium (about 200 MB). To skip that, use `--skip-browser` on Linux and macOS, or `-SkipBrowser` on Windows. To install or repair it later:

```bash
aidy browser install
```

On Linux, Chromium also needs some system libraries. Installing them takes root, so the command may ask for your password. If the **Browser** page says that libraries are missing, run this command once on the machine Aidy runs on.

Chromium's own sandbox is used wherever the system allows it. It isn't available when Aidy runs as root, or on Linux systems that block it for programs they didn't package. The server log says so when that's the case.

## Using your own Playwright setup

Aidy runs the browser itself as long as the `playwright` server on the **MCP Servers** page is set up the way Playwright documents it: `npx @playwright/mcp@latest`. If you add any option or environment variable, Aidy starts that program as you wrote it instead. All agents then share one browser, without the live view and everything else on this page. That includes the clean browser for customers and the block on your network, so don't give it to agents that talk to customers.
