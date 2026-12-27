import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type { WaitingApprovalDto } from '@aidyagent/shared-types';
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
