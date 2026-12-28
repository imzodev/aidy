/** Which network addresses agents may reach. */

/**
 * `internal`: this machine or its network, which strangers mustn't reach.
 * `never`: hands out the machine's own credentials, so nobody needs it.
 */
export type AddressKind = 'public' | 'internal' | 'never';

export type NetworkAddress = { address: string; family: number };

export type NetworkGuardOptions = {
  /** Whether this machine and its network may be reached. */
  allowInternal: boolean;
  /** Injectable for tests. */
  lookup?: ((host: string) => Promise<NetworkAddress[]>) | undefined;
  kindOf?: ((address: string, port: number) => AddressKind) | undefined;
};
