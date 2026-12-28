import { describe, expect, it } from 'vitest';
import { inputsForChange, shortcutFor } from './browser-input';

const press = (key: string, init: KeyboardEventInit = {}) =>
  shortcutFor(new KeyboardEvent('keydown', { key, ...init }));

describe('shortcutFor', () => {
  it('sends keys that type nothing, with what is held down', () => {
    expect(press('Enter')).toBe('Enter');
    expect(press('Tab', { shiftKey: true })).toBe('Shift+Tab');
    expect(press('ArrowLeft', { ctrlKey: true })).toBe(
      'ControlOrMeta+ArrowLeft',
    );
    expect(press('A', { metaKey: true })).toBe('ControlOrMeta+a');
  });

  it('leaves characters, pasting and the AltGr key to the text field', () => {
    expect(press('a')).toBeUndefined();
    expect(press('ñ')).toBeUndefined();
    expect(press('v', { ctrlKey: true })).toBeUndefined();
    expect(
      press('q', { ctrlKey: true, altKey: true, modifierAltGraph: true }),
    ).toBeUndefined();
    expect(press('Enter', { isComposing: true })).toBeUndefined();
  });

  it('ignores keys that are for the browser around it', () => {
    expect(press('F5')).toBeUndefined();
    expect(press('Unidentified')).toBeUndefined();
  });
});

describe('inputsForChange', () => {
  it('sends a character as a key press', () => {
    expect(inputsForChange(' ', ' a')).toEqual([{ type: 'key', key: 'a' }]);
    expect(inputsForChange(' ', ' \n')).toEqual([
      { type: 'key', key: 'Enter' },
    ]);
  });

  it('sends other letters and pasted text as text', () => {
    expect(inputsForChange(' ', ' é')).toEqual([{ type: 'text', text: 'é' }]);
    expect(inputsForChange(' ', ' hello there')).toEqual([
      { type: 'text', text: 'hello there' },
    ]);
  });

  it('follows a phone that corrects the word it is on', () => {
    expect(inputsForChange(' hola', ' hols')).toEqual([
      { type: 'key', key: 'Backspace' },
      { type: 'key', key: 's' },
    ]);
    expect(inputsForChange(' ', '')).toEqual([
      { type: 'key', key: 'Backspace' },
    ]);
  });
});
