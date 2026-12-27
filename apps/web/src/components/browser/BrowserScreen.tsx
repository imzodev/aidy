import { createEffect, createSignal, onCleanup, onMount } from 'solid-js';
import type {
  BrowserLiveInput,
  BrowserScreenProps,
} from '@aidyagent/shared-types';
import { inputsForChange, shortcutFor } from '../../lib/browser-input';

/** Moves and scrolls in between are put together. */
const SEND_EVERY_MS = 40;
/** A finger never stays perfectly still during a tap. */
const TAP_MOVES_MAX = 8;
const LINE_HEIGHT = 40;
/** Phones only report a deletion when there is something to delete. */
const FILLER = ' ';

type Point = { x: number; y: number };

/**
 * The picture of a page. While the person is in control, what they do on it
 * happens on the page: clicks, scrolling, and typing through a hidden text
 * field, which also brings up the keyboard of a phone.
 */
export function BrowserScreen(props: BrowserScreenProps) {
  let canvas: HTMLCanvasElement | undefined;
  let keyboard: HTMLTextAreaElement | undefined;
  let timer: number | undefined;
  let move: Point | undefined;
  let scroll: (Point & { dx: number; dy: number }) | undefined;
  let finger: (Point & { id: number; start: Point; pans: boolean }) | undefined;
  let typed = FILLER;
  // Where the keyboard's field is, so a phone scrolls the right spot into view.
  const [touched, setTouched] = createSignal<Point>({ x: 0, y: 0 });

  const flush = () => {
    window.clearTimeout(timer);
    timer = undefined;
    if (move) props.onInput({ type: 'pointer', action: 'move', ...move });
    if (scroll) props.onInput({ type: 'wheel', ...scroll });
    move = undefined;
    scroll = undefined;
  };
  const flushSoon = () => {
    timer ??= window.setTimeout(flush, SEND_EVERY_MS);
  };
  const send = (...inputs: BrowserLiveInput[]) => {
    flush();
    inputs.forEach(props.onInput);
  };
  onCleanup(() => window.clearTimeout(timer));

  /** The point of the page under the pointer. */
  const pointAt = (event: MouseEvent): Point => {
    const box = canvas?.getBoundingClientRect();
    if (!box?.width || !box.height) return { x: 0, y: 0 };
    const scale = (at: number, length: number, size: number) =>
      Math.min(Math.max((at / length) * size, 0), size - 1);
    return {
      x: scale(event.clientX - box.left, box.width, props.size.width),
      y: scale(event.clientY - box.top, box.height, props.size.height),
    };
  };

  const scrollBy = (at: Point, dx: number, dy: number) => {
    scroll = {
      ...at,
      dx: (scroll?.dx ?? 0) + dx,
      dy: (scroll?.dy ?? 0) + dy,
    };
    flushSoon();
  };

  const clearKeyboard = () => {
    typed = FILLER;
    if (!keyboard) return;
    keyboard.value = FILLER;
    keyboard.setSelectionRange(FILLER.length, FILLER.length);
  };
  const focusKeyboard = () => {
    clearKeyboard();
    keyboard?.focus({ preventScroll: true });
  };

  const rememberSpot = (event: PointerEvent) => {
    const box = canvas?.parentElement?.getBoundingClientRect();
    if (!box) return;
    setTouched({ x: event.clientX - box.left, y: event.clientY - box.top });
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!props.active || event.button !== 0) return;
    // Keeps the focus where it is put below.
    event.preventDefault();
    const at = pointAt(event);
    rememberSpot(event);
    if (event.pointerType === 'touch') {
      finger ??= { ...at, id: event.pointerId, start: at, pans: false };
      return;
    }
    canvas?.setPointerCapture(event.pointerId);
    focusKeyboard();
    send({ type: 'pointer', action: 'down', ...at });
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!props.active) return;
    const at = pointAt(event);
    if (event.pointerType !== 'touch') {
      move = at;
      flushSoon();
      return;
    }
    if (finger?.id !== event.pointerId) return;
    const { start } = finger;
    finger.pans ||= Math.hypot(at.x - start.x, at.y - start.y) > TAP_MOVES_MAX;
    if (!finger.pans) return;
    scrollBy(start, finger.x - at.x, finger.y - at.y);
    finger = { ...finger, ...at };
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!props.active) return;
    if (event.pointerType !== 'touch') {
      if (event.button !== 0) return;
      send({ type: 'pointer', action: 'up', ...pointAt(event) });
      return;
    }
    if (finger?.id !== event.pointerId) return;
    const { start, pans } = finger;
    finger = undefined;
    if (pans || event.type === 'pointercancel') return;
    clearKeyboard();
    send(
      { type: 'pointer', action: 'down', ...start },
      { type: 'pointer', action: 'up', ...start },
    );
  };

  const onWheel = (event: WheelEvent) => {
    if (!props.active) return;
    event.preventDefault();
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? LINE_HEIGHT
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? props.size.height
          : 1;
    scrollBy(pointAt(event), event.deltaX * unit, event.deltaY * unit);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Neither Aidy's own shortcuts nor Escape, which would close the dialog.
    event.stopPropagation();
    if (!props.active) return;
    const key = shortcutFor(event);
    if (!key) return;
    event.preventDefault();
    clearKeyboard();
    send({ type: 'key', key });
  };

  const onType = (event: InputEvent) => {
    if (!keyboard) return;
    const { value } = keyboard;
    send(...inputsForChange(typed, value));
    typed = value;
    // A phone still changes the word it is on.
    if (!event.isComposing) clearKeyboard();
  };

  onMount(() => {
    // Solid's own handler couldn't keep the page around it from scrolling.
    canvas?.addEventListener('wheel', onWheel, { passive: false });
    props.onReady({
      focusKeyboard,
      draw: async (jpeg) => {
        const picture = await createImageBitmap(jpeg);
        if (canvas) {
          if (canvas.width !== picture.width) canvas.width = picture.width;
          if (canvas.height !== picture.height) canvas.height = picture.height;
          canvas.getContext('2d')?.drawImage(picture, 0, 0);
        }
        picture.close();
      },
    });
  });

  createEffect(() => {
    if (!props.active) {
      keyboard?.blur();
    } else if (window.matchMedia?.('(pointer: fine)').matches) {
      // On a phone this would cover half of the page with the keyboard.
      focusKeyboard();
    }
  });

  return (
    <>
      <canvas
        ref={canvas}
        role="img"
        aria-label="The page in the agent's browser"
        class={`max-h-full max-w-full bg-white ${
          props.active ? 'touch-none cursor-default' : 'cursor-not-allowed'
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      <textarea
        ref={keyboard}
        aria-label="Type on the page"
        tabIndex={props.active ? 0 : -1}
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        // Smaller text makes iPhones zoom in.
        class="pointer-events-none absolute h-px w-px resize-none overflow-hidden border-0 p-0 text-[16px] opacity-0"
        style={{ left: `${touched().x}px`, top: `${touched().y}px` }}
        on:keydown={onKeyDown}
        onInput={onType}
        onCompositionEnd={clearKeyboard}
      />
    </>
  );
}
