import { networkInterfaces } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addressKind, addressKindHere } from './addresses';

vi.mock('node:os', () => ({ networkInterfaces: vi.fn(() => ({})) }));

describe('addressKind', () => {
  it.each([
    '8.8.8.8',
    '172.15.0.1',
    '172.32.0.1',
    '100.63.0.1',
    '192.169.0.1',
    '2606:4700::1111',
    '::ffff:8.8.8.8',
    '64:ff9b::808:808',
  ])('%s is public', (address) => {
    expect(addressKind(address)).toBe('public');
  });

  it.each([
    '127.0.0.1',
    '127.8.9.1',
    '0.0.0.0',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:c0a8:101',
    '64:ff9b::127.0.0.1',
    '64:ff9b::a00:1',
  ])('%s is internal', (address) => {
    expect(addressKind(address)).toBe('internal');
  });

  it.each([
    '169.254.169.254',
    '169.254.170.2',
    '::ffff:169.254.169.254',
    '64:ff9b::a9fe:a9fe',
    'fe80::1',
    'fe80::1%eth0',
    'fd00:ec2::254',
    'fd20:ce::254',
    '100.100.100.200',
    '168.63.129.16',
  ])('%s is for nobody', (address) => {
    expect(addressKind(address)).toBe('never');
  });
});

describe('addressKindHere', () => {
  afterEach(() => vi.mocked(networkInterfaces).mockReset());

  it('only counts websites as public on the machine’s own address', () => {
    vi.mocked(networkInterfaces).mockReturnValue({
      eth0: [
        {
          address: '203.0.113.7',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:01',
          internal: false,
          cidr: '203.0.113.7/24',
        },
      ],
    });
    expect(addressKindHere('203.0.113.7', 443)).toBe('public');
    expect(addressKindHere('203.0.113.7', 5432)).toBe('internal');
    expect(addressKindHere('::ffff:203.0.113.7', 5432)).toBe('internal');
    expect(addressKindHere('203.0.113.8', 5432)).toBe('public');
  });
});
