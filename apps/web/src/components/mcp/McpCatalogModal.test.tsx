import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import type { McpCatalogEntry } from '@aidyagent/shared-types';

const { listMcpCatalog } = vi.hoisted(() => ({ listMcpCatalog: vi.fn() }));
vi.mock('../../lib/api', () => ({
  listMcpCatalog,
  mcpOAuthOrigin: () => 'http://192.168.1.10:3001',
}));

import { McpCatalogModal } from './McpCatalogModal';

const entry = (
  id: string,
  name: string,
  overrides: Partial<McpCatalogEntry> = {},
): McpCatalogEntry => ({
  id,
  name,
  description: `${name} things`,
  category: 'google',
  account: 'google',
  setup: 'oauth-own-app',
  url: 'https://example.com',
  docsUrl: 'https://example.com/docs',
  installed: false,
  appReady: false,
  ...overrides,
});
const gmail = entry('gmail', 'Gmail');
const drive = entry('google-drive', 'Google Drive');
const docs = entry('google-docs', 'Google Docs', { installed: true });
const outlook = entry('outlook', 'Outlook', {
  category: 'microsoft',
  account: 'microsoft',
});

describe('McpCatalogModal', () => {
  const onConnect = vi.fn(async () => {});
  const open = async (...entries: McpCatalogEntry[]) => {
    listMcpCatalog.mockResolvedValue({ entries });
    render(() => <McpCatalogModal onConnect={onConnect} onClose={() => {}} />);
    const [connect] = await screen.findAllByRole('button', { name: 'Connect' });
    return connect!;
  };
  const type = (label: string, value: string) =>
    fireEvent.input(screen.getByLabelText(label), { target: { value } });

  beforeEach(() => {
    onConnect.mockClear();
    onConnect.mockImplementation(async () => {});
  });

  it('sets up Google once for the apps that are ticked', async () => {
    fireEvent.click(await open(gmail, drive, docs, outlook));
    // Google doesn't come back to an IP address.
    expect(
      screen.getByText('http://localhost:3001/api/mcp/oauth/callback'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Google Docs')).toBeNull();
    expect(screen.queryByLabelText('Outlook')).toBeNull();

    const submit = screen.getByRole('button', {
      name: 'Save and sign in with Google',
    });
    type('Client ID', ' id ');
    expect(submit).toBeDisabled();
    type('Client secret', 'secret');
    fireEvent.click(screen.getByLabelText('Google Drive'));
    fireEvent.click(submit);
    expect(onConnect).toHaveBeenCalledWith({
      entries: [gmail, drive],
      clientId: 'id',
      clientSecret: 'secret',
    });
  });

  it('asks only for the app ID for Outlook', async () => {
    fireEvent.click(await open(outlook));
    expect(screen.queryByLabelText('Client secret')).toBeNull();
    type('Application (client) ID', 'app');
    fireEvent.click(
      screen.getByRole('button', { name: 'Save and sign in with Microsoft' }),
    );
    expect(onConnect).toHaveBeenCalledWith({
      entries: [outlook],
      clientId: 'app',
    });
  });

  it('goes straight to the sign-in once that is done', async () => {
    const ready = { ...gmail, appReady: true };
    fireEvent.click(await open(ready));
    expect(onConnect).toHaveBeenCalledWith({ entries: [ready] });
  });

  it('shows what was added when the rest failed', async () => {
    fireEvent.click(await open(gmail, drive));
    type('Client ID', 'id');
    type('Client secret', 'secret');
    onConnect.mockRejectedValueOnce(new Error('No encryption key'));
    listMcpCatalog.mockResolvedValue({
      entries: [
        { ...gmail, installed: true },
        { ...drive, appReady: true },
      ],
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Save and sign in with Google' }),
    );
    await waitFor(() =>
      expect(screen.getByText('No encryption key')).toBeInTheDocument(),
    );
    expect(screen.getByText('Added')).toBeInTheDocument();
  });
});
