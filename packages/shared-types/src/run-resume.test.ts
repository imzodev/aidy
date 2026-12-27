import { describe, expect, it } from 'vitest';
import {
  planInterruptedRuns,
  readRunResumeInfo,
  RUN_RESUME_MAX_AGE_MS,
} from './run-resume.js';

const NOW = Date.parse('2026-12-11T12:00:00Z');

function run(
  id: string,
  sessionId: string,
  minutesAgo: number,
  metadata: Record<string, unknown> | null,
) {
  return {
    id,
    sessionId,
    startedAt: new Date(NOW - minutesAgo * 60_000),
    createdAt: new Date(NOW - minutesAgo * 60_000),
    metadata,
  };
}

const chat = { resume: { kind: 'chat', attended: true } };

describe('readRunResumeInfo', () => {
  it('reads a valid tag', () => {
    expect(readRunResumeInfo(chat)).toEqual({ kind: 'chat', attended: true });
    expect(readRunResumeInfo({ resume: { kind: 'channel' } })).toEqual({
      kind: 'channel',
      attended: false,
    });
  });

  it("keeps the chat's approval mode only when it is a known one", () => {
    const read = (approvalMode: unknown) =>
      readRunResumeInfo({
        resume: { kind: 'chat', attended: true, approvalMode },
      });
    expect(read('ask')).toEqual({
      kind: 'chat',
      attended: true,
      approvalMode: 'ask',
    });
    expect(read('sudo')).toEqual({ kind: 'chat', attended: true });
  });

  it('ignores missing or unknown tags', () => {
    expect(readRunResumeInfo(null)).toBeUndefined();
    expect(readRunResumeInfo({})).toBeUndefined();
    expect(readRunResumeInfo({ resume: { kind: 'task' } })).toBeUndefined();
    expect(readRunResumeInfo({ resume: 'chat' })).toBeUndefined();
  });
});

describe('planInterruptedRuns', () => {
  it('resumes a recent tagged run and fails untagged ones', () => {
    const tagged = run('a', 's1', 2, chat);
    const untagged = run('b', 's2', 2, null);
    const plan = planInterruptedRuns([tagged, untagged], NOW);
    expect(plan.resume).toEqual([
      { run: tagged, info: { kind: 'chat', attended: true } },
    ]);
    expect(plan.fail).toEqual([untagged]);
  });

  it('fails a tagged run that is too old', () => {
    const old = run('a', 's1', RUN_RESUME_MAX_AGE_MS / 60_000 + 1, chat);
    const plan = planInterruptedRuns([old], NOW);
    expect(plan.resume).toEqual([]);
    expect(plan.fail).toEqual([old]);
  });

  it('continues only the newest run of a session', () => {
    const older = run('a', 's1', 10, chat);
    const newer = run('b', 's1', 1, chat);
    const plan = planInterruptedRuns([older, newer], NOW);
    expect(plan.resume.map((r) => r.run.id)).toEqual(['b']);
    expect(plan.fail).toEqual([older]);
  });

  it('falls back to createdAt when startedAt is missing', () => {
    const r = { ...run('a', 's1', 1, chat), startedAt: null };
    expect(planInterruptedRuns([r], NOW).resume).toHaveLength(1);
  });
});
