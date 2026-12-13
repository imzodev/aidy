import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, waitFor } from '@solidjs/testing-library';
import type { RunCheckpointSummary } from '@aidyagent/shared-types';
import { ReplyChangesBar } from './ReplyChangesBar';
import { ChatView } from './ChatView';
import type { SessionMessage } from '../lib/types';

const checkpoint: RunCheckpointSummary = {
  runId: 'r1',
  createdAt: '2026-12-13T10:00:00Z',
  files: [
    { path: 'src/a.ts', change: 'modified', restorable: true },
    { path: 'src/b.ts', change: 'created', restorable: true },
  ],
};

describe('ReplyChangesBar', () => {
  it('shows the count and lists the files when opened', () => {
    render(() => <ReplyChangesBar checkpoint={checkpoint} onUndo={vi.fn()} />);
    expect(screen.getByText(/Changed 2 files/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Changed 2 files/));
    expect(screen.getByText('src/a.ts')).toBeInTheDocument();
    expect(screen.getByText(/\(new\)/)).toBeInTheDocument();
  });

  it('undoes, and asks before overwriting later changes', async () => {
    const onUndo = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, conflicts: ['src/a.ts'] })
      .mockResolvedValueOnce({ ok: true, restored: ['src/a.ts'], skipped: [] });
    render(() => <ReplyChangesBar checkpoint={checkpoint} onUndo={onUndo} />);
    fireEvent.click(screen.getByRole('button', { name: /^undo$/i }));
    await waitFor(() =>
      expect(
        screen.getByText(/has changed since this reply/),
      ).toBeInTheDocument(),
    );
    expect(onUndo).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole('button', { name: /undo anyway/i }));
    await waitFor(() => expect(onUndo).toHaveBeenLastCalledWith(true));
  });

  it('shows an undone reply without the button', () => {
    render(() => (
      <ReplyChangesBar
        checkpoint={{ ...checkpoint, undoneAt: '2026-12-13T10:05:00Z' }}
        onUndo={vi.fn()}
      />
    ));
    expect(screen.getByText(/Undid changes to 2 files/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^undo$/i })).toBeNull();
  });
});

describe('ChatView with checkpoints', () => {
  const msg = (id: string, role: 'user' | 'assistant', runId?: string) =>
    ({
      id,
      sessionId: 's1',
      role,
      content: `${role} ${id}`,
      sequence: Number(id),
      createdAt: '2026-12-13T10:00:00Z',
      ...(runId ? { runId } : {}),
    }) as SessionMessage;

  it("puts the bar once, under the reply's last message", () => {
    render(() => (
      <ChatView
        isLoading={false}
        messages={[
          msg('1', 'user'),
          msg('2', 'assistant', 'r1'),
          msg('3', 'assistant', 'r1'),
          msg('4', 'user'),
        ]}
        checkpoints={[checkpoint]}
      />
    ));
    const bars = screen.getAllByTestId('reply-changes');
    expect(bars).toHaveLength(1);
    const last = screen.getByText('assistant 3');
    expect(
      last.compareDocumentPosition(bars[0]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
