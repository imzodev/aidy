import { describe, expect, it } from 'vitest';
import { parseApprovalAnswer, withoutAnswerHints } from './answer.js';

describe('answers to a list', () => {
  it('are two numbers and nothing else', () => {
    expect(parseApprovalAnswer('101 2')).toEqual({
      decision: 'yes',
      code: 101,
      choice: 2,
    });
    expect(parseApprovalAnswer('"101 2"')?.choice).toBe(2);
    expect(parseApprovalAnswer('101-3')?.choice).toBe(3);
    for (const text of ['101', '1012', '101 2 people', '10 2', '101 250']) {
      expect(parseApprovalAnswer(text)?.choice).toBeUndefined();
    }
  });

  it('are taken out of what an agent writes', () => {
    const waiting = new Set([101]);
    expect(withoutAnswerHints('Reply 101 2 to confirm', waiting)).toBe(
      'Reply (number removed) 2 to confirm',
    );
    expect(withoutAnswerHints('Room 101, floor 12', waiting)).toBe(
      'Room 101, floor 12',
    );
    expect(withoutAnswerHints('Call 5551 2', waiting)).toBe('Call 5551 2');
  });
});

describe('parseApprovalAnswer', () => {
  it.each([
    ['yes 101', { decision: 'yes', code: 101 }],
    ['Sí 101', { decision: 'yes', code: 101 }],
    ['SI 101.', { decision: 'yes', code: 101 }],
    // Some keyboards send the accent as a separate character.
    ['si\u0301 101', { decision: 'yes', code: 101 }],
    ['ok #101', { decision: 'yes', code: 101 }],
    ['"yes 101"', { decision: 'yes', code: 101 }],
    ['*sí, 101*', { decision: 'yes', code: 101 }],
    ['siempre 101', { decision: 'always', code: 101 }],
    ['Always 101!', { decision: 'always', code: 101 }],
    ['no 101', { decision: 'no', code: 101 }],
    [
      'No 101, too expensive',
      { decision: 'no', code: 101, reason: 'too expensive' },
    ],
    [
      'no 101 muy caro\nespera',
      { decision: 'no', code: 101, reason: 'muy caro\nespera' },
    ],
    ['sí', { decision: 'yes' }],
    [' ok ', { decision: 'yes' }],
    ['no.', { decision: 'no' }],
    ['always', { decision: 'always' }],
  ])('reads %j', (text, answer) => {
    expect(parseApprovalAnswer(text)).toEqual(answer);
  });

  it.each([
    'ok 101 but change the subject',
    'yes please send it',
    'sí, pero mañana',
    'no, better tomorrow',
    'no way',
    'nope',
    'okay then',
    'oklahoma 101',
    'yesterday 101',
    'siempre me pasa lo mismo',
    '101',
    'when is 101 due? yes 101',
    '',
  ])('leaves %j to the agent', (text) => {
    expect(parseApprovalAnswer(text)).toBeUndefined();
  });
});

describe('withoutAnswerHints', () => {
  const waiting = new Set([101]);

  it('takes out the number of a waiting request', () => {
    const text = withoutAnswerHints(
      'Reply "yes 101" to confirm the appointment, or responde SÍ, 101.',
      waiting,
    );
    expect(text).not.toContain('101');
    expect(text).toContain('confirm the appointment');
  });

  it('leaves every other text as it is', () => {
    for (const text of [
      'Sí, 250 pesos.',
      'Request 101 is waiting for you.',
      'Yes 1015 of them arrived.',
    ]) {
      expect(withoutAnswerHints(text, waiting)).toBe(text);
    }
    expect(withoutAnswerHints('Reply yes 101', new Set())).toBe(
      'Reply yes 101',
    );
  });
});
