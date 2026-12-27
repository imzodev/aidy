import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type {
  BrowserLiveViewProps,
  WaitingApprovalDto,
} from '@aidyagent/shared-types';

vi.mock('./browser/BrowserLiveView', () => ({
  BrowserLiveView: (props: BrowserLiveViewProps) => (
    <button type="button" onClick={() => void props.onDone?.()}>
      Finish in {props.browserId}
    </button>
  ),
}));

import { ApprovalRequestCard } from './ApprovalRequestCard';

const request: WaitingApprovalDto = {
  id: 'r1',
  code: 101,
  title: 'Use Gmail: send message',
  details: '> to: ana@example.com\n> body: **[click](https://evil.example)**',
  agentId: 'support',
  agentName: 'Support',
  askedBy: 'customer +5215550002222',
  chatSessionId: 's1',
  alwaysLabel: 'Always allow gmail: send message, for any customer',
  createdAt: '2026-12-27T10:00:00.000Z',
  expiresAt: null,
};

describe('ApprovalRequestCard', () => {
  it('shows what runs and for whom, with the arguments as plain text', () => {
    const { container } = render(() => (
      <ApprovalRequestCard request={request} onAnswer={async () => {}} />
    ));
    expect(screen.getByText('Use Gmail: send message')).toBeInTheDocument();
    expect(container.textContent).toContain('customer +5215550002222');
    expect(container.textContent).toContain('[click](https://evil.example)');
    expect(container.querySelector('a')).toBeNull();
  });

  it('sends each answer', async () => {
    const onAnswer = vi.fn(async () => {});
    render(() => <ApprovalRequestCard request={request} onAnswer={onAnswer} />);
    for (const [name, decision] of [
      ['Allow once', 'yes'],
      ['Deny', 'no'],
      [/^Always allow gmail/, 'always'],
    ] as const) {
      const button = screen.getByRole('button', { name });
      await waitFor(() => expect(button).not.toBeDisabled());
      fireEvent.click(button);
      expect(onAnswer).toHaveBeenLastCalledWith('r1', decision);
    }
  });

  it('opens the browser for a step the person has to do there', async () => {
    const onAnswer = vi.fn(async () => {});
    const { alwaysLabel: _none, ...held } = request;
    render(() => (
      <ApprovalRequestCard
        request={{
          ...held,
          title: 'Do a step in the browser yourself',
          details: '> Sign in to the shop',
          browserId: 'chat:s1',
          confirmation: {
            service: 'Playwright',
            question: '',
            options: [{ value: 'done', label: "I'm done" }],
          },
        }}
        onAnswer={onAnswer}
      />
    ));
    // It's a request for help, not for permission.
    expect(screen.queryByText(/Do you want to allow this/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open browser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish in chat:s1' }));
    expect(onAnswer).toHaveBeenLastCalledWith('r1', 'yes', 'done');

    fireEvent.click(screen.getByRole('button', { name: "I'm done" }));
    expect(onAnswer).toHaveBeenLastCalledWith('r1', 'yes', 'done');
    const no = screen.getByRole('button', { name: "I won't do this" });
    await waitFor(() => expect(no).not.toBeDisabled());
    fireEvent.click(no);
    expect(onAnswer).toHaveBeenLastCalledWith('r1', 'no');
  });

  it("offers the service's own answers when it is the one asking", async () => {
    const onAnswer = vi.fn(async () => {});
    const { alwaysLabel: _none, ...held } = request;
    render(() => (
      <ApprovalRequestCard
        request={{
          ...held,
          confirmation: {
            service: 'Gmail',
            question: 'Allow Aidy to use send_message?',
            options: [
              { value: 'ALLOW_ONCE', label: 'Allow this time' },
              { value: 'ALLOW_TOOL_ALWAYS', label: 'Always allow this tool' },
            ],
          },
        }}
        onAnswer={onAnswer}
      />
    ));
    expect(screen.getByText('Gmail asks:')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Always allow this tool' }),
    );
    expect(onAnswer).toHaveBeenLastCalledWith('r1', 'yes', 'ALLOW_TOOL_ALWAYS');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Deny' })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onAnswer).toHaveBeenLastCalledWith('r1', 'no');
  });

  it('offers no "always" when the server does not, and shows errors', async () => {
    const { alwaysLabel: _none, ...once } = request;
    render(() => (
      <ApprovalRequestCard
        request={once}
        onAnswer={async () => {
          throw new Error('Request 101 was already answered.');
        }}
      />
    ));
    expect(screen.queryByRole('button', { name: /always/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'already answered',
    );
  });
});
