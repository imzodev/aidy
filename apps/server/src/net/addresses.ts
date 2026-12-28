import { BlockList, isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { AddressKind } from '@aidyagent/shared-types';

function listOf(ranges: readonly string[]): BlockList {
  const list = new BlockList();
  for (const range of ranges) {
    const [address = '', prefix = ''] = range.split('/');
    list.addSubnet(address, Number(prefix), isIPv6(address) ? 'ipv6' : 'ipv4');
  }
  return list;
}

/** Where clouds answer a machine with its own credentials and setup. */
const NEVER = listOf([
  '169.254.0.0/16',
  'fe80::/10',
  // AWS, Google Cloud, Alibaba, Azure
  'fd00:ec2::/32',
  'fd20:ce::/32',
  '100.100.100.200/32',
  '168.63.129.16/32',
]);

const INTERNAL = listOf([
  '0.0.0.0/8',
  '10.0.0.0/8',
  // Shared by providers, and what Tailscale uses.
  '100.64.0.0/10',
  '127.0.0.0/8',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '224.0.0.0/4',
  '240.0.0.0/4',
  // Includes ::1 and ::
  '::/96',
  '64:ff9b:1::/48',
  '2001::/32',
  '2002::/16',
  'fc00::/7',
  'fec0::/10',
  'ff00::/8',
]);

/** Reaches an IPv4 address from an IPv6 network. */
const NAT64 = listOf(['64:ff9b::/96']);

/** The IPv4 address in the last four bytes of an IPv6 address. */
function embeddedIPv4(address: string): string {
  // The URL parser writes every address the same way: hex, `::` for zeros.
  const groups = new URL(`http://[${address}]`).hostname
    .slice(1, -1)
    .split(':')
    .slice(-2)
    .map((group) => parseInt(group || '0', 16));
  return groups.flatMap((group) => [group >> 8, group & 255]).join('.');
}

/** What kind of address this is, whoever's machine it is asked on. */
export function addressKind(address: string): AddressKind {
  const plain = address.split('%')[0] ?? '';
  const family = isIPv6(plain) ? 'ipv6' : 'ipv4';
  if (family === 'ipv6' && NAT64.check(plain, family)) {
    return addressKind(embeddedIPv4(plain));
  }
  // IPv4 addresses written as IPv6 (::ffff:127.0.0.1) match the IPv4 ranges.
  if (NEVER.check(plain, family)) return 'never';
  return INTERNAL.check(plain, family) ? 'internal' : 'public';
}

const WEB_PORTS = new Set([80, 443]);

/**
 * Like `addressKind`, for the machine this runs on. On its public address, only
 * websites are public: a firewall may keep other services from the outside, but
 * doesn't stop the machine itself.
 */
export function addressKindHere(address: string, port: number): AddressKind {
  const kind = addressKind(address);
  if (kind !== 'public' || WEB_PORTS.has(port)) return kind;
  const own = new BlockList();
  for (const { address: mine, family } of Object.values(
    networkInterfaces(),
  ).flatMap((found) => found ?? [])) {
    own.addAddress(mine, family === 'IPv6' ? 'ipv6' : 'ipv4');
  }
  return own.check(address, isIPv6(address) ? 'ipv6' : 'ipv4')
    ? 'internal'
    : 'public';
}
