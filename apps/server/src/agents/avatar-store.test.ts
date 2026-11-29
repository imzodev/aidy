import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AGENT_AVATAR_MAX_BYTES,
  AgentAvatarStore,
  validateGlb,
} from './avatar-store';

const glbHeader = (version = 2) => {
  const bytes = Buffer.alloc(24);
  bytes.writeUInt32LE(0x46546c67, 0);
  bytes.writeUInt32LE(version, 4);
  return bytes;
};

describe('validateGlb', () => {
  it('accepts a glTF 2.0 binary', () => {
    expect(validateGlb(glbHeader())).toBeNull();
  });

  it('rejects other files, old versions and oversized files', () => {
    expect(validateGlb(Buffer.from('{"asset":{"version":"2.0"}}'))).toMatch(
      /Not a binary glTF/,
    );
    expect(validateGlb(glbHeader(1))).toMatch(/glTF 2.0/);
    expect(validateGlb(Buffer.alloc(AGENT_AVATAR_MAX_BYTES + 1))).toMatch(
      /too large/,
    );
  });
});

describe('AgentAvatarStore', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true });
  });
  const makeStore = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avatars-'));
    dirs.push(dir);
    return new AgentAvatarStore(path.join(dir, 'avatars'));
  };

  it('saves, reads and removes an agent’s file', async () => {
    const store = makeStore();
    expect(await store.read('a')).toBeNull();
    await store.save('a', glbHeader());
    expect((await store.read('a'))?.equals(glbHeader())).toBe(true);
    await store.remove('a');
    expect(await store.read('a')).toBeNull();
  });

  it('refuses ids that would leave its directory', () => {
    const store = makeStore();
    expect(() => store.filePath('../escape')).toThrow();
    expect(() => store.filePath('nested/x')).toThrow();
  });
});
