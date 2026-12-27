import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpServerConfig } from '@aidyagent/config';
import type { MicrosoftAccounts } from './accounts';
import { GraphClient } from './graph';
import { createOutlookServer } from './outlook';

export type MicrosoftConnectorOptions = {
  accounts: MicrosoftAccounts;
  getTimezone: () => string;
  /** Injectable for tests. */
  fetchFn?: FetchLike | undefined;
};

/** Starts Aidy's own Outlook server, and gives the end to connect to. */
export type OpenMicrosoftServer = (
  config: McpServerConfig,
) => Promise<InMemoryTransport>;

export const createMicrosoftConnector =
  ({
    accounts,
    getTimezone,
    fetchFn,
  }: MicrosoftConnectorOptions): OpenMicrosoftServer =>
  async (config) => {
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    const graph = new GraphClient({
      getToken: (renew) => accounts.accessToken(config, renew),
      fetchFn,
    });
    await createOutlookServer({ graph, getTimezone }).connect(theirs);
    return ours;
  };
