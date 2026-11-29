import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Largest custom avatar accepted (bytes, after base64 decoding). */
export const AGENT_AVATAR_MAX_BYTES = 10 * 1024 * 1024;

/** `glTF` as a little-endian uint32: the first 4 bytes of every .glb. */
const GLB_MAGIC = 0x46546c67;

/** Why a buffer isn't an acceptable .glb, or null when it is. */
export function validateGlb(bytes: Buffer): string | null {
  if (bytes.length > AGENT_AVATAR_MAX_BYTES) {
    return `File is too large (max ${AGENT_AVATAR_MAX_BYTES / 1024 / 1024} MB)`;
  }
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== GLB_MAGIC) {
    return 'Not a binary glTF (.glb) file';
  }
  if (bytes.readUInt32LE(4) !== 2) {
    return 'Only glTF 2.0 .glb files are supported';
  }
  return null;
}

/** The route a stored avatar is served from (relative to the API host). */
export function agentAvatarUrl(agentId: string, version: number): string {
  return `/api/agents/${encodeURIComponent(agentId)}/avatar?v=${version}`;
}

/**
 * Custom 3D avatars on disk: one `<agentId>.glb` per agent under `baseDir`.
 */
export class AgentAvatarStore {
  constructor(private readonly baseDir: string) {}

  /** The file for an agent, refusing ids that would escape baseDir. */
  filePath(agentId: string): string {
    const file = path.resolve(this.baseDir, `${agentId}.glb`);
    if (path.dirname(file) !== path.resolve(this.baseDir)) {
      throw new Error('Invalid agent id');
    }
    return file;
  }

  async save(agentId: string, bytes: Buffer): Promise<void> {
    const file = this.filePath(agentId);
    await fs.mkdir(this.baseDir, { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, bytes);
    await fs.rename(tmp, file);
  }

  /** The stored bytes, or null when the agent has no custom avatar. */
  async read(agentId: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.filePath(agentId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async remove(agentId: string): Promise<void> {
    await fs.rm(this.filePath(agentId), { force: true });
  }
}
