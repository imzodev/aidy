import { describe, expect, it } from 'vitest';
import { redactToolArgs } from './audit-redact.js';

describe('redactToolArgs', () => {
  it('removes secrets by key and inline in commands', () => {
    const out = redactToolArgs('exec_run', {
      command:
        'curl -H "Authorization: Bearer abc.def" https://x --token=hunter2',
      apiKey: 'sk-123',
    });
    expect(out).not.toContain('abc.def');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('sk-123');
    expect(out).toContain('curl');
  });
  it('records only the length of text typed into a page', () => {
    const out = redactToolArgs('playwright::browser_type', {
      element: 'Password field',
      text: 'correct horse',
    });
    expect(out).not.toContain('correct horse');
    expect(out).toContain('[13 chars]');
    expect(out).toContain('Password field');
  });
  it('redacts form field values and truncates long args', () => {
    const form = redactToolArgs('p::browser_fill_form', {
      fields: [{ name: 'email', value: 'a@b.c' }],
    });
    expect(form).not.toContain('a@b.c');
    const long = redactToolArgs('exec_run', { command: 'x'.repeat(5000) });
    expect(long.length).toBeLessThan(1100);
  });
});
