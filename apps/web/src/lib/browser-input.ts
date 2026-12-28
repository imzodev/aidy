/** Turns what the person types into what the page in the live view gets. */

import type { BrowserLiveInput } from '@aidyagent/shared-types';

/** Keys that do something instead of typing a character. */
const NAMED_KEYS = new Set([
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/**
 * The key or shortcut to send for a key press, e.g. `Shift+Tab`. Undefined for
 * characters, which arrive as text: only so do accents, other alphabets and the
 * keyboards of phones work. Pasting is left to the browser for the same reason.
 */
export function shortcutFor(event: KeyboardEvent): string | undefined {
  // On Windows, AltGr is reported as Ctrl and Alt.
  if (event.isComposing || event.getModifierState('AltGraph')) return undefined;
  const command = event.ctrlKey || event.metaKey;
  const isNamed = NAMED_KEYS.has(event.key);
  const isShortcut =
    command && /^[a-z0-9]$/i.test(event.key) && event.key.toLowerCase() !== 'v';
  if (!isNamed && !isShortcut) return undefined;
  return [
    ...(command ? ['ControlOrMeta'] : []),
    ...(event.altKey ? ['Alt'] : []),
    ...(event.shiftKey ? ['Shift'] : []),
    isNamed ? event.key : event.key.toLowerCase(),
  ].join('+');
}

const typeText = (text: string): BrowserLiveInput => {
  if (text === '\n') return { type: 'key', key: 'Enter' };
  // Some pages only react to real key presses, e.g. in fields for a code.
  return /^[\x20-\x7e]$/.test(text)
    ? { type: 'key', key: text }
    : { type: 'text', text };
};

/**
 * What to send when a text field changed from one content to another. Keyboards
 * of phones change a word while it's typed instead of sending single keys.
 */
export function inputsForChange(
  before: string,
  after: string,
): BrowserLiveInput[] {
  let same = 0;
  while (same < before.length && before[same] === after[same]) same += 1;
  const added = after.slice(same);
  return [
    ...Array.from(
      { length: before.length - same },
      (): BrowserLiveInput => ({ type: 'key', key: 'Backspace' }),
    ),
    ...(added ? [typeText(added)] : []),
  ];
}
