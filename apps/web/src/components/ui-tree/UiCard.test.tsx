import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@solidjs/testing-library';
import type { UiSpec } from '@aidyagent/shared-types';
import { UiCard } from './UiCard';

afterEach(() => cleanup());

// Plain-object factory (a Proxy module mock hangs vitest collection here).
vi.mock('lucide-solid', () => ({
  X: () => <span data-testid="x" />,
  Circle: () => <span data-testid="pending" />,
  CircleCheck: () => <span data-testid="done" />,
  CircleMinus: () => <span data-testid="skipped" />,
  LoaderCircle: () => <span data-testid="in-progress" />,
}));

const planSpec: UiSpec = {
  id: 'plan-abc',
  title: 'Plan: Add a flag',
  root: {
    type: 'plan',
    summary: 'Read, then edit.',
    steps: [
      { key: 'read', title: 'Read the config', after: [] },
      { key: 'edit', title: 'Add the flag', after: ['read'] },
    ],
  },
};

describe('UiCard — plan', () => {
  it('lists the steps with their order', () => {
    const { getByText } = render(() => <UiCard spec={planSpec} />);
    expect(getByText('Read the config')).toBeTruthy();
    expect(getByText('After 1')).toBeTruthy();
  });

  it('answers with the chosen action and any feedback', async () => {
    const onRespond = vi.fn();
    const { getByText, getByPlaceholderText } = render(() => (
      <UiCard spec={planSpec} onRespond={onRespond} />
    ));
    fireEvent.input(getByPlaceholderText(/What should change/), {
      target: { value: 'Also docs' },
    });
    fireEvent.click(getByText('Keep planning'));
    expect(onRespond).toHaveBeenCalledWith({
      uiId: 'plan-abc',
      action: 'submit',
      values: { choice: 'revise' },
      comment: 'Also docs',
    });
  });

  it('hides the buttons once answered', () => {
    const { queryByText } = render(() => <UiCard spec={planSpec} readOnly />);
    expect(queryByText('Run here')).toBeNull();
  });
});

describe('UiCard — checklist', () => {
  it('shows each step with its status', () => {
    const { getByTestId, getByText } = render(() => (
      <UiCard
        spec={{
          id: 'plan-progress-abc',
          root: {
            type: 'checklist',
            items: [
              { label: 'Read', status: 'done' },
              { label: 'Edit', status: 'in_progress' },
            ],
          },
        }}
      />
    ));
    expect(getByText('Edit')).toBeTruthy();
    expect(getByTestId('done')).toBeTruthy();
    expect(getByTestId('in-progress')).toBeTruthy();
  });
});
