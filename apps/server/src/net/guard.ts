import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import type {
  NetworkAddress,
  NetworkGuardOptions,
} from '@aidyagent/shared-types';
import { addressKindHere } from './addresses';

const REMEMBER_MS = 30_000;
const REMEMBERED_MAX = 1_000;

export class BlockedAddressError extends Error {
  constructor(host: string) {
    super(
      `Access to "${host}" is blocked: it is an internal address of the machine or network Aidy runs in.`,
    );
    this.name = 'BlockedAddressError';
  }
}

const defaultPort = (protocol: string): number =>
  protocol === 'https:' || protocol === 'wss:' ? 443 : 80;

export const portOf = (url: { port: string; protocol: string }): number =>
  Number(url.port) || defaultPort(url.protocol);

/** Makes a connection use these addresses instead of looking them up again. */
export const pinnedTo =
  (addresses: readonly NetworkAddress[]): LookupFunction =>
  (host, options, callback) => {
    const [first] = addresses;
    if (options.all) callback(null, [...addresses]);
    else if (first) callback(null, first.address, first.family);
    else callback(new Error(`No address for ${host}`), '');
  };

/**
 * Decides which addresses may be connected to.
 *
 * It looks at the addresses a name stands for, not at the name: any name can
 * point to an internal address. Whoever connects must use the addresses it
 * returns, since a second lookup can give others.
 */
export class NetworkGuard {
  private readonly known = new Map<
    string,
    { until: number; addresses: Promise<NetworkAddress[]> }
  >();

  constructor(private readonly options: NetworkGuardOptions) {}

  /** The addresses of a host that may be used. Throws if there are none. */
  async resolve(host: string, port: number): Promise<NetworkAddress[]> {
    const name = host.replace(/^\[|\]$/g, '');
    const family = isIP(name);
    const found = family
      ? [{ address: name, family }]
      : await this.lookUp(name.toLowerCase());
    const kindOf = this.options.kindOf ?? addressKindHere;
    const allowed = found.filter(({ address }) => {
      const kind = kindOf(address, port);
      return (
        kind === 'public' || (kind === 'internal' && this.options.allowInternal)
      );
    });
    if (allowed.length === 0) throw new BlockedAddressError(host);
    return allowed;
  }

  /** Whether a web address may be opened. Unknown names may: they just fail. */
  async allows(address: string): Promise<boolean> {
    if (!URL.canParse(address)) return true;
    const url = new URL(address);
    if (!/^(https?|wss?):$/.test(url.protocol)) return true;
    try {
      await this.resolve(url.hostname, portOf(url));
      return true;
    } catch (err) {
      return !(err instanceof BlockedAddressError);
    }
  }

  /** A page opens many connections to the same few hosts at once. */
  private lookUp(name: string): Promise<NetworkAddress[]> {
    const now = Date.now();
    const known = this.known.get(name);
    if (known && known.until > now) return known.addresses;
    if (this.known.size >= REMEMBERED_MAX) this.known.clear();
    const addresses = this.askSystem(name);
    this.known.set(name, { until: now + REMEMBER_MS, addresses });
    addresses.catch(() => this.known.delete(name));
    return addresses;
  }

  private async askSystem(name: string): Promise<NetworkAddress[]> {
    // Browsers know these names by themselves, but not every system does.
    if (/(^|\.)localhost\.?$/.test(name)) {
      return [
        { address: '127.0.0.1', family: 4 },
        { address: '::1', family: 6 },
      ];
    }
    return this.options.lookup
      ? this.options.lookup(name)
      : lookup(name, { all: true });
  }
}
