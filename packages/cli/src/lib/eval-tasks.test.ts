import { describe, expect, it } from 'vitest';
import { parseEvalTask } from './eval-tasks.js';

describe('parseEvalTask', () => {
  it('accepts a valid task', () => {
    const t = parseEvalTask(
      JSON.stringify({
        id: 'a',
        prompt: 'p',
        checks: [{ type: 'tool_called', name: 'x' }],
      }),
      'a.json',
    );
    expect(t.id).toBe('a');
    expect(t.description).toBe('');
  });

  it('rejects unknown check types and names the file', () => {
    expect(() =>
      parseEvalTask(
        JSON.stringify({ id: 'a', prompt: 'p', checks: [{ type: 'nope' }] }),
        'bad.json',
      ),
    ).toThrow(/bad\.json/);
  });

  it('rejects invalid JSON', () => {
    expect(() => parseEvalTask('{', 'x.json')).toThrow(/invalid JSON/);
  });
});
