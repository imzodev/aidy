import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type {
  BrowserLiveHandlers,
  BrowserLiveInput,
  BrowserLiveState,
} from '@aidyagent/shared-types';

const { connectToBrowser } = vi.hoisted(() => ({ connectToBrowser: vi.fn() }));
vi.mock('../../lib/api-browser', () => ({ connectToBrowser }));

import { BrowserLiveView } from './BrowserLiveView';

const PAGE: BrowserLiveState = {
  type: 'state',
  tabs: [{ id: 't1', title: 'Shop', url: 'https://shop.example', shown: true }],
  url: 'https://shop.example/login',
  size: { width: 1280, height: 800 },
  control: 'agent',
};

describe('BrowserLiveView', () => {
  let handlers: BrowserLiveHandlers;
  let sent: BrowserLiveInput[];
  const close = vi.fn();
  const show = async (state: Partial<BrowserLiveState> = {}) => {
    await waitFor(() => expect(connectToBrowser).toHaveBeenCalled());
    handlers.onState({ ...PAGE, ...state });
  };
  const button = (name: string) => screen.getByRole('button', { name });

  beforeEach(() => {
    vi.clearAllMocks();
    sent = [];
    connectToBrowser.mockImplementation(
      async (_id: string, given: BrowserLiveHandlers) => {
        handlers = given;
        return { send: (input: BrowserLiveInput) => sent.push(input), close };
      },
    );
  });

  it('only watches until the person takes over', async () => {
    const { container, unmount } = render(() => (
      <BrowserLiveView browserId="sales" />
    ));
    expect(connectToBrowser.mock.calls[0]?.[0]).toBe('sales');
    await show();
    const canvas = container.querySelector('canvas');
    if (!canvas) throw new Error('no picture');
    fireEvent.pointerDown(canvas, { button: 0 });
    expect(sent).toEqual([]);
    expect(screen.getByLabelText('Address')).toHaveAttribute('readonly');

    fireEvent.click(button('Take over'));
    expect(sent).toEqual([{ type: 'take_over' }]);
    await show({ control: 'you' });
    fireEvent.click(button('Reload'));
    fireEvent.input(screen.getByLabelText('Address'), {
      target: { value: 'example.com' },
    });
    const form = screen.getByLabelText('Address').closest('form');
    if (form) fireEvent.submit(form);
    fireEvent.click(button('Hand back'));
    expect(sent.slice(1)).toEqual([
      { type: 'go', to: 'reload' },
      { type: 'open', url: 'example.com' },
      { type: 'hand_back' },
    ]);
    unmount();
    expect(close).toHaveBeenCalled();
  });

  it('sends keys to the page, and not to Aidy around it', async () => {
    const around = vi.fn();
    document.addEventListener('keydown', around);
    render(() => <BrowserLiveView browserId="sales" />);
    await show({ control: 'you' });
    fireEvent.keyDown(screen.getByLabelText('Type on the page'), {
      key: 'Escape',
    });
    document.removeEventListener('keydown', around);
    expect(sent).toEqual([{ type: 'key', key: 'Escape' }]);
    expect(around).not.toHaveBeenCalled();
  });

  it('shows what the page asks, and the entries of a dropdown', async () => {
    render(() => <BrowserLiveView browserId="sales" />);
    await show({
      control: 'you',
      dialog: { kind: 'prompt', message: 'Your name?', defaultValue: 'Ana' },
    });
    expect(screen.getByText('Your name?')).toBeInTheDocument();
    fireEvent.click(button('OK'));
    await show({
      control: 'you',
      options: [
        { label: 'Mexico', selected: true, disabled: false },
        { label: 'Peru', selected: false, disabled: false },
      ],
    });
    fireEvent.click(button('Peru'));
    expect(sent).toEqual([
      { type: 'answer_dialog', accept: true, text: 'Ana' },
      { type: 'choose', index: 1 },
    ]);
  });

  it('tells the agent when the person is done', async () => {
    const onDone = vi.fn(async () => {});
    render(() => <BrowserLiveView browserId="sales" onDone={onDone} />);
    await show({ control: 'you', waitingFor: 'Sign in to the shop' });
    expect(screen.getByText('Sign in to the shop')).toBeInTheDocument();
    fireEvent.click(button("I'm done"));
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('goes on where the person was after a lost connection', async () => {
    vi.useFakeTimers();
    try {
      render(() => <BrowserLiveView browserId="sales" />);
      await vi.advanceTimersByTimeAsync(0);
      handlers.onState({ ...PAGE, control: 'you' });
      handlers.onDisconnect(undefined);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(connectToBrowser).toHaveBeenCalledTimes(2);
      handlers.onState({ ...PAGE, control: 'other' });
      expect(sent).toEqual([{ type: 'take_over' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says why it closed, and can open it again', async () => {
    render(() => <BrowserLiveView browserId="sales" />);
    await show();
    handlers.onDisconnect('The browser was closed.');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The browser was closed.',
    );
    expect(connectToBrowser).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Open it again'));
    expect(connectToBrowser).toHaveBeenCalledTimes(2);
  });
});
