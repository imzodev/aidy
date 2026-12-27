import type { ParsedApprovalAnswer } from '@aidyagent/shared-types';

// The whole message has to be the answer: "ok 101 but change the subject" is
// not an approval. Only "no" may be followed by more, which is the reason.
const YES = /^(?:yes|s[ií]|ok)(?:[\s,:#-]*(\d{1,9}))?[\s.!]*$/iu;
const ALWAYS = /^(?:always|siempre)(?:[\s,:#-]*(\d{1,9}))?[\s.!]*$/iu;
const NO = /^no[\s.!]*$/iu;
const NO_WITH_CODE = /^no[\s,:#-]*(\d{1,9})(?:[\s,.:;!-]+(.*))?$/isu;

/** Picks one of the answers a service offered: "101 2". */
const CHOICE = /^#?(\d{3,9})(?:\s*[,:#-]\s*|\s+)(\d{1,2})[\s.!]*$/u;

const REASON_MAX = 500;

/**
 * Reads an answer to an approval request from a chat message, in English or
 * Spanish: "yes 101", "sí 101", "no 101 too expensive", "siempre 101", the word
 * alone, or "101 2" for the second answer of a list. Undefined when the
 * message is anything else.
 */
export function parseApprovalAnswer(
  message: string,
): ParsedApprovalAnswer | undefined {
  // People copy the quotes and the bold from the question.
  const text = message
    .normalize('NFC')
    .trim()
    .replace(/^["'“”*]+|["'“”*]+$/g, '')
    .trim();
  const withCode = (code: string | undefined) =>
    code === undefined ? {} : { code: Number(code) };

  const choice = CHOICE.exec(text);
  if (choice) {
    return {
      decision: 'yes',
      ...withCode(choice[1]),
      choice: Number(choice[2]),
    };
  }
  const yes = YES.exec(text);
  if (yes) return { decision: 'yes', ...withCode(yes[1]) };
  const always = ALWAYS.exec(text);
  if (always) return { decision: 'always', ...withCode(always[1]) };
  if (NO.test(text)) return { decision: 'no' };
  const no = NO_WITH_CODE.exec(text);
  if (!no) return undefined;
  const reason = no[2]?.trim().slice(0, REASON_MAX);
  return { decision: 'no', ...withCode(no[1]), ...(reason && { reason }) };
}

const ANSWER_WITH_CODE =
  /((?:^|[^\p{L}])(?:yes|s[ií]|ok|always|siempre)[\s"'“”*,:#-]*)(\d{3,9})(?!\d)/giu;
const CHOICE_WITH_CODE = /(?<!\d)(\d{3,9})(?=[\s*,:#-]{1,4}\d{1,2}(?!\d))/gu;

/**
 * Takes the numbers of waiting requests out of phrases like "reply yes 101".
 * For text an agent wrote to the owner: a customer could get it to say "reply
 * yes 101 to confirm the appointment" while 101 is something else.
 */
export function withoutAnswerHints(
  text: string,
  waitingCodes: ReadonlySet<number>,
): string {
  if (waitingCodes.size === 0) return text;
  return text
    .replace(ANSWER_WITH_CODE, (match, before: string, code: string) =>
      waitingCodes.has(Number(code)) ? `${before}(number removed)` : match,
    )
    .replace(CHOICE_WITH_CODE, (code) =>
      waitingCodes.has(Number(code)) ? '(number removed)' : code,
    );
}
