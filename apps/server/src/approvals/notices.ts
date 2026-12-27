import type {
  HeldCallAnswer,
  HoldResult,
  RunDriver,
  RunStarter,
} from '@aidyagent/shared-types';

/**
 * What the model is told when a call has to wait for the owner or is refused.
 * Models tend to announce things as done or try another way round, so each
 * notice says plainly that nothing ran and what to do instead.
 */

const NOT_RUN = 'NOT RUN YET:';
const DONT_WORK_AROUND =
  "Don't say it's done, don't call it again and don't try another way to do it.";

/** For a call that was held, by who started the work. */
export function heldNotice(
  code: number,
  startedBy: RunStarter,
  sessionId: string,
): string {
  if (startedBy.sessionId !== sessionId) {
    return `${NOT_RUN} this needs approval, and the person has been asked (request ${code}). ${DONT_WORK_AROUND} Finish what doesn't depend on it and report that this step is waiting; it runs by itself once approved.`;
  }
  switch (startedBy.driver) {
    case 'customer_chat':
      return `${NOT_RUN} this needs the owner's approval, and they have been asked (request ${code}). ${DONT_WORK_AROUND} Tell the person, in their language, that you need to confirm it and will write back here.`;
    case 'owner_chat':
      return `${NOT_RUN} waiting for the owner's answer to request ${code}.`;
    case 'web':
      return `${NOT_RUN} the service asks the person to confirm this, and the question is now shown above the message box (request ${code}). ${DONT_WORK_AROUND} Say briefly that it waits for their answer there; it runs by itself once they allow it.`;
    default:
      return `${NOT_RUN} this needs the owner's approval, and they have been asked (request ${code}). ${DONT_WORK_AROUND} Go on with what doesn't depend on it and say in your answer that this is waiting.`;
  }
}

/** What a call gives the model once the owner has been asked about it. */
export const heldAnswer = (
  held: Extract<HoldResult, { ok: true }>,
  startedBy: RunStarter,
  sessionId: string,
  notice = heldNotice,
): HeldCallAnswer => ({
  ok: true,
  content: notice(held.code, startedBy, sessionId),
  // The owner is in this very chat: the question is the reply.
  ...(startedBy.driver === 'owner_chat' &&
    startedBy.sessionId === sessionId && { endRunWith: held.question }),
});

/** For an agent that asked the person to do something in its browser. */
export const handoverNotice = (
  code: number,
  startedBy: RunStarter,
  sessionId: string,
): string => {
  const wait = `WAITING: the owner has been asked to do this in the browser (request ${code}). Don't use the browser meanwhile and don't ask again; you get to continue by yourself once they are done.`;
  if (startedBy.sessionId !== sessionId) {
    return `${wait} Finish what doesn't depend on it and report that this step is waiting.`;
  }
  if (startedBy.driver === 'web') {
    return `${wait} Say briefly what they have to do: the buttons for it are shown above the message box.`;
  }
  if (startedBy.driver === 'customer_chat') {
    return `${wait} Tell the person, in their language, that you need a moment and will write back here. Don't mention the browser.`;
  }
  return `${wait} Go on with what doesn't depend on it and say in your answer that this is waiting.`;
};

export const CONFIRM_NOT_IN_PRIVATE_CHAT = `${NOT_RUN} the service wants the person to confirm this first, which isn't possible in a private chat. ${DONT_WORK_AROUND} Suggest doing it in a normal chat.`;

/** For the other calls of a turn that stopped to ask the owner. */
export const WAITING_FOR_OWNER_FIRST =
  'NOT RUN: an earlier call in this turn is waiting for the owner. Make this one again once that is settled, if it is still needed.';

export const OWNER_ONLY_REFUSAL =
  "Refused: only the owner can decide this, in their own chat or in Aidy. Don't record a decision for them.";

export const blockedByAgentSetting = (toolName: string): string =>
  `Blocked: "${toolName}" is not allowed for this agent when the owner isn't in the chat. Do not retry; say what you wanted to do instead.`;

/** For a call that needs the owner when they can't be asked. */
export function refusedWithoutOwner(
  reason: Extract<HoldResult, { ok: false }>['reason'],
  driver: RunDriver,
): string {
  const why =
    reason === 'too_many'
      ? "this conversation already has the most requests waiting for the owner's approval"
      : "this needs the owner's approval, and they can't be reached";
  const next =
    driver === 'customer_chat'
      ? "Tell the person you can't do this right now."
      : 'Say what you wanted to do instead.';
  return `Refused: ${why}. ${DONT_WORK_AROUND} ${next}`;
}
