import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import type { AppConfig } from '../../../lib/api';
import { AssistantTab } from './AssistantTab';

vi.mock('../../../lib/api', () => ({
  forgetLearnedMemories: vi.fn(),
  listChannels: vi.fn(async () => []),
  listScheduled: vi.fn(),
  triggerPulse: vi.fn(),
}));

const provider = (id: string, vendorFamily: string, enabled = true) => ({
  id,
  name: id.toUpperCase(),
  vendorFamily,
  enabled,
  models: [],
});

function renderTab(
  providers: ReturnType<typeof provider>[],
  transcription?: AppConfig['transcription'],
) {
  const onChange = vi.fn();
  const config = {
    version: 1,
    defaults: {},
    providers,
    agents: [],
    ...(transcription && { transcription }),
  } as unknown as AppConfig;
  render(() => (
    <AssistantTab
      config={() => config}
      onChange={onChange}
      hasChanges={false}
    />
  ));
  const select = screen.getByLabelText(
    'Turned into text by',
  ) as HTMLSelectElement;
  return { onChange, select };
}

describe('AssistantTab voice notes', () => {
  afterEach(cleanup);

  it('offers only the providers that can listen', () => {
    const { onChange, select } = renderTab([
      provider('gemini', 'gemini'),
      provider('openai', 'openai-compatible'),
      provider('anthropic', 'anthropic'),
      provider('old', 'gemini', false),
    ]);
    expect([...select.options].map((o) => o.text)).toEqual([
      'Automatic (OPENAI)',
      'OPENAI',
      'GEMINI',
      'Off',
    ]);
    expect(select.value).toBe('auto');
    fireEvent.change(select, { target: { value: 'off' } });
    expect(onChange).toHaveBeenCalledWith({
      transcription: { provider: 'off' },
    });
  });

  it('says when no provider can', () => {
    renderTab([provider('anthropic', 'anthropic')]);
    expect(
      screen.getByText(/None of your providers can do this/),
    ).toBeInTheDocument();
  });

  it('keeps a provider set in the JSON config', () => {
    const { select } = renderTab([], { provider: 'local', model: 'whisper' });
    expect(select.value).toBe('local');
  });
});
