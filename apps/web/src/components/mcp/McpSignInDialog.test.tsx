import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type { McpPendingSignIn } from '@aidyagent/shared-types';

const { completeMcpOAuth, getMcpSignInCode } = vi.hoisted(() => ({
  completeMcpOAuth: vi.fn(),
  getMcpSignInCode: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ completeMcpOAuth, getMcpSignInCode }));

import { McpSignInDialog } from './McpSignInDialog';

describe('McpSignInDialog', () => {
  const onDone = vi.fn();
  const onRetry = vi.fn();
  const show = (signIn: McpPendingSignIn) =>
    render(() => (
      <McpSignInDialog
        signIn={signIn}
        onDone={onDone}
        onRetry={onRetry}
        onClose={() => {}}
      />
    ));

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  describe('with a code', () => {
    const signIn: McpPendingSignIn = {
      kind: 'code',
      serverId: 'outlook',
      serverName: 'Outlook',
      code: {
        userCode: 'ABCD1234',
        verificationUrl: 'https://microsoft.com/devicelogin',
        expiresAt: '2026-01-01T00:15:00.000Z',
      },
    };

    it('closes by itself once the code was typed', async () => {
      vi.useFakeTimers();
      getMcpSignInCode
        .mockResolvedValueOnce({ status: 'waiting' })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue({ status: 'signed_in' });
      show(signIn);
      expect(screen.getByText('ABCD1234')).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: "Open Microsoft's page" }),
      ).toHaveAttribute('href', 'https://microsoft.com/devicelogin');
      await vi.advanceTimersByTimeAsync(4_500);
      expect(onDone).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(getMcpSignInCode).toHaveBeenCalledTimes(3);
    });

    it('offers a new code when it did not work', async () => {
      vi.useFakeTimers();
      getMcpSignInCode.mockResolvedValue({
        status: 'failed',
        error: 'The code has expired.',
      });
      show(signIn);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The code has expired.',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Get a new code' }));
      expect(onRetry).toHaveBeenCalled();
    });
  });

  it('finishes with a pasted address, and says when it is the wrong one', async () => {
    show({ kind: 'paste', serverId: 'gmail', serverName: 'Google' });
    const finish = screen.getByRole('button', { name: 'Finish sign-in' });
    expect(finish).toBeDisabled();
    fireEvent.input(screen.getByLabelText('Address of the last page'), {
      target: { value: ' http://localhost:3001/?state=a&code=b ' },
    });
    completeMcpOAuth.mockRejectedValueOnce(new Error('Wrong address'));
    fireEvent.click(finish);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Wrong address'),
    );
    expect(onDone).not.toHaveBeenCalled();

    completeMcpOAuth.mockResolvedValueOnce({
      serverId: 'gmail',
      success: false,
      error: "Access to Google Drive wasn't allowed.",
    });
    fireEvent.click(finish);
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        "Access to Google Drive wasn't allowed.",
      ),
    );
    expect(completeMcpOAuth).toHaveBeenLastCalledWith(
      'http://localhost:3001/?state=a&code=b',
    );
  });
});
