/** Told to the agent after the automatic check found problems. */
export function checksFailedNotice(lastRound: boolean): string {
  return [
    '[CHECKS_FAILED]',
    'You changed code and the project checks above fail. Fix the errors they report, then finish.',
    lastRound
      ? 'This was the last automatic check. If you cannot fix everything, say plainly which checks still fail and why.'
      : 'The checks run again when you finish.',
    '[/CHECKS_FAILED]',
  ].join('\n');
}

/** Told to the agent when it changed code and running the checks needs approval. */
export const CHECKS_NEEDED_NOTICE = [
  '[CHECKS_NEEDED]',
  'You changed code but did not check it. Call code_check now; the person will be asked to approve the commands once.',
  'If they deny it, finish and say the change is unchecked.',
  '[/CHECKS_NEEDED]',
].join('\n');
