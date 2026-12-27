import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import type {
  BrowserDto,
  BrowserLiveViewProps,
  BrowserOverview,
} from '@aidyagent/shared-types';

const api = vi.hoisted(() => ({
  closeBrowser: vi.fn(async () => {}),
  forgetBrowser: vi.fn(async () => {}),
  installBrowser: vi.fn(async () => {}),
}));
vi.mock('../../lib/api-browser', () => api);

const [overview, setOverview] = createSignal<BrowserOverview>();
vi.mock('../../lib/browsers-live', () => ({
  useBrowsers: () => ({ overview, error: () => undefined }),
  useHandovers: () => () => undefined,
  refreshBrowsers: vi.fn(),
  finishHandover: vi.fn(),
}));
vi.mock('../browser/BrowserLiveView', () => ({
  BrowserLiveView: (props: BrowserLiveViewProps) => (
    <p>Live view of {props.browserId}</p>
  ),
}));

import { BrowserPage } from './BrowserPage';

const SALES: BrowserDto = {
  id: 'sales',
  agentId: 'sales',
  agentName: 'Sales',
  open: true,
  chats: ['s1'],
  title: 'Shop',
  url: 'https://shop.example',
  personInControl: false,
};

describe('BrowserPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setOverview({ install: { state: 'ready' }, browsers: [SALES] });
  });

  it('shows what each agent is doing, and opens it', () => {
    render(() => <BrowserPage />);
    expect(screen.getByText('Shop · https://shop.example')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Watch' }));
    expect(screen.getByText('Live view of sales')).toBeInTheDocument();
  });

  it('shows who needs the person', () => {
    setOverview({
      install: { state: 'ready' },
      browsers: [{ ...SALES, waitingFor: 'Sign in to the shop' }],
    });
    render(() => <BrowserPage />);
    expect(screen.getByText(/Sign in to the shop/)).toBeInTheDocument();
  });

  it('signs a browser out only after asking', async () => {
    render(() => <BrowserPage />);
    fireEvent.click(
      screen.getByRole('button', { name: /Sales out of everything/ }),
    );
    expect(api.forgetBrowser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() =>
      expect(api.forgetBrowser).toHaveBeenCalledWith('sales'),
    );
  });

  it('has nothing to sign out of in a clean browser', () => {
    setOverview({
      install: { state: 'ready' },
      browsers: [{ ...SALES, id: 'chat:s1', onlyForChat: 's1' }],
    });
    render(() => <BrowserPage />);
    expect(screen.getByText(/clean browser for one chat/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /out of everything/ }),
    ).toBeNull();
  });

  it('downloads the browser when it is missing', () => {
    setOverview({
      install: { state: 'failed', error: 'No space left' },
      browsers: [],
    });
    render(() => <BrowserPage />);
    expect(screen.getByText('No space left')).toBeInTheDocument();
    expect(screen.getByText(/No agent uses the browser/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(api.installBrowser).toHaveBeenCalled();
  });
});
