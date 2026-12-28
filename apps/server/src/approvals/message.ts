import {
  describeAllowRule,
  isBrowserHandover,
  type ApprovalRequest,
  type HeldToolRequest,
  type HeldWorkflowStep,
  type McpConfirmation,
  type McpConfirmationOption,
} from '@aidyagent/shared-types';
import { connectorName } from '../tools/connector-policy.js';

/** Room for the server's own lines within one WhatsApp message. */
const DETAILS_MAX = 2_800;
const NAME_MAX = 80;

/** One line, without the line breaks that could imitate the server's lines. */
const oneLine = (text: string, max = NAME_MAX): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

const lowerFirst = (text: string): string =>
  text.charAt(0).toLowerCase() + text.slice(1);

/** What "always" would cover, or undefined if it isn't offered. */
export function alwaysCovers(request: HeldToolRequest): string | undefined {
  if (!request.allowRule) return undefined;
  const rule = oneLine(describeAllowRule(request.allowRule));
  return request.startedBy.driver === 'customer_chat'
    ? `${rule}, for any customer`
    : rule;
}

/** What a plain "yes" picks: letting it run this one time. */
export const plainYes = (
  confirmation: McpConfirmation,
): McpConfirmationOption | undefined =>
  confirmation.options.find((o) => /once/i.test(o.value)) ??
  confirmation.options[0];

/** A service's own question, with its answers as it worded them. */
function buildServiceQuestion(
  code: number,
  request: HeldToolRequest,
  confirmation: McpConfirmation,
  agentName: string,
): string {
  const service = connectorName(request.call.name);
  const yes = plainYes(confirmation);
  return [
    `🔐 ${service} asks you to confirm: ${oneLine(agentName)} wants to ${lowerFirst(request.title)}`,
    ...(request.askedBy ? [`Asked for by: ${oneLine(request.askedBy)}`] : []),
    ...(request.details ? ['', request.details] : []),
    '',
    ...(confirmation.question ? [oneLine(confirmation.question, 300)] : []),
    ...confirmation.options.map((option, i) =>
      option === yes
        ? `Reply "yes ${code}" for: ${oneLine(option.label)}`
        : `Reply "${code} ${i + 1}" for: ${oneLine(option.label)}`,
    ),
    `Reply "no ${code}" to refuse.`,
  ].join('\n');
}

/** An agent that needs the person to do something in its browser. */
function buildHandover(
  code: number,
  request: HeldToolRequest,
  agentName: string,
): string {
  return [
    `🖐 ${oneLine(agentName)} needs you in its browser`,
    ...(request.askedBy ? [`Asked for by: ${oneLine(request.askedBy)}`] : []),
    '',
    request.details,
    '',
    'Open Aidy → Browser and press "Take over".',
    `Reply "yes ${code}" when you are done, or "no ${code}" if you won't do it.`,
  ].join('\n');
}

/** The question sent to the owner's chat. */
export function buildToolQuestion(
  code: number,
  request: HeldToolRequest,
  agentName: string,
): string {
  if (isBrowserHandover(request.call.name)) {
    return buildHandover(code, request, agentName);
  }
  if (request.confirmation) {
    return buildServiceQuestion(code, request, request.confirmation, agentName);
  }
  const always = alwaysCovers(request);
  const details =
    request.details.length > DETAILS_MAX
      ? `${request.details.slice(0, DETAILS_MAX)}…\n(+${request.details.length - DETAILS_MAX} characters not shown)`
      : request.details;
  return [
    `🔐 ${oneLine(agentName)} wants to ${lowerFirst(request.title)}`,
    ...(request.askedBy ? [`Asked for by: ${oneLine(request.askedBy)}`] : []),
    ...(details ? ['', details] : []),
    '',
    `Reply "yes ${code}" to allow it once or "no ${code}" to refuse.`,
    ...(always ? [`"always ${code}" also stops asking for ${always}.`] : []),
  ].join('\n');
}

export function buildStepQuestion(
  code: number,
  step: HeldWorkflowStep,
): string {
  return [
    `⏳ "${oneLine(step.taskTitle)}" needs your approval: ${oneLine(step.title, 300)}`,
    '',
    `Reply "yes ${code}" to approve or "no ${code}" to reject. You can add a reason after the number.`,
  ].join('\n');
}

/** A request in a few words, for lists and confirmations. */
export function describeRequest(request: ApprovalRequest): string {
  const { payload } = request;
  return payload.kind === 'tool'
    ? oneLine(payload.title)
    : `${oneLine(payload.taskTitle)}: ${oneLine(payload.title)}`;
}

function buildHandoverAnswer(request: ApprovalRequest): string {
  if (request.status === 'approved') {
    return '[The owner says they did what you asked for in the browser. The result follows. Continue from there and tell the person in this chat what matters to them.]';
  }
  const reason = request.note
    ? ` Their reason: "${oneLine(request.note, 500)}"`
    : '';
  return `[The owner won't do the step in the browser you asked for (request ${request.code}).${reason} Don't ask again. Say what can't be finished without it, if it matters to the person in this chat.]`;
}

/** The message that starts the run acting on the answer. */
export function buildAnswerPrompt(
  request: ApprovalRequest,
  payload: HeldToolRequest,
): string {
  if (isBrowserHandover(payload.call.name)) {
    return buildHandoverAnswer(request);
  }
  const what = `request ${request.code} (${oneLine(payload.title)})`;
  if (request.status !== 'approved') {
    const reason = request.note
      ? ` Their reason: "${oneLine(request.note, 500)}"`
      : '';
    return `[The owner said no to ${what}. It did not run.${reason} Don't try it again or another way. Tell the person in this chat, if it matters to them.]`;
  }
  if (payload.scope === 'browser') {
    return `[The owner approved ${what}. You can interact with pages in the browser for about 10 minutes. The page may have changed: look at it again, then continue.]`;
  }
  return `[The owner approved ${what}. Aidy runs it now, exactly as approved; the result follows. Check it, continue from there and tell the person in this chat how it went.]`;
}

/** For a yes that no longer counts, because it was about another file. */
export function buildFileChangedPrompt(
  request: ApprovalRequest,
  payload: HeldToolRequest,
): string {
  return `[The owner approved request ${request.code} (${oneLine(payload.title)}), but the file was changed after they saw it, so it was not sent. If it should still go out, send it again: the owner is asked about the new file.]`;
}

/** Passes a helper agent's outcome back to the chat the work came from. */
export function buildReportPrompt(
  request: ApprovalRequest,
  payload: HeldToolRequest,
  agentName: string,
  report: string,
): string {
  const answer = request.status === 'approved' ? 'approved' : 'refused';
  return `[Request ${request.code} (${oneLine(payload.title)}) from the agent "${oneLine(agentName)}", which you had given work to, was ${answer} by the owner. The agent now reports:]\n\n${report}\n\n[Continue from there and tell the person in this chat what matters to them.]`;
}
