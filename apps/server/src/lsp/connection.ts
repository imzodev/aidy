import { spawn, type ChildProcess } from 'node:child_process';
import type { LspMessage } from '@aidyagent/shared-types';
import { buildScrubbedEnv } from '../exec/env.js';
import { createLogger } from '../lib/logger.js';

const log = createLogger('lsp');

/**
 * JSON-RPC over a language server's stdin/stdout, with the protocol's
 * Content-Length framing. Answers the few requests servers send back.
 */
export class LspConnection {
  private readonly child: ChildProcess;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private readonly listeners = new Map<string, ((params: unknown) => void)[]>();
  private closedWith: Error | undefined;

  constructor(command: string, args: string[], cwd: string) {
    this.child = spawn(command, args, {
      cwd,
      // Electron's binary runs scripts as plain Node with this set.
      env: { ...buildScrubbedEnv(), ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.stdout?.on('data', (chunk: Buffer) => this.onData(chunk));
    this.child.stderr?.on('data', () => undefined);
    this.child.on('error', (err) => this.close(err));
    this.child.on('exit', (code) =>
      this.close(new Error(`language server exited (code ${code ?? '?'})`)),
    );
  }

  get closed(): Error | undefined {
    return this.closedWith;
  }

  private close(err: Error) {
    if (this.closedWith) return;
    this.closedWith = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private send(message: LspMessage) {
    if (this.closedWith) throw this.closedWith;
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.child.stdin?.write(
      Buffer.concat([
        Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'),
        body,
      ]),
    );
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const length = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1]);
      if (!Number.isFinite(length)) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const start = headerEnd + 4;
      if (this.buffer.length < start + length) return;
      const body = this.buffer.subarray(start, start + length).toString('utf8');
      this.buffer = this.buffer.subarray(start + length);
      try {
        this.dispatch(JSON.parse(body) as LspMessage);
      } catch (err) {
        log.warn('Bad message from language server', { err });
      }
    }
  }

  private dispatch(msg: LspMessage) {
    if (msg.method && msg.id !== undefined && msg.id !== null) {
      // A request from the server: configuration, capability registration,
      // progress tokens. Plain answers keep it going.
      const result =
        msg.method === 'workspace/configuration'
          ? ((msg.params as { items?: unknown[] })?.items ?? []).map(() => null)
          : null;
      this.send({ jsonrpc: '2.0', id: msg.id, result });
      return;
    }
    if (msg.method) {
      for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      return;
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    }
  }

  request<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    if (this.closedWith) return Promise.reject(this.closedWith);
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: '2.0', method, params });
  }

  on(method: string, fn: (params: unknown) => void) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn]);
  }

  async shutdown() {
    if (this.closedWith) return;
    try {
      await this.request('shutdown', null, 3_000);
      this.notify('exit', null);
    } catch {
      // Stopping anyway.
    }
    // Wait for the process to go, so its files are released (Windows).
    await new Promise<void>((done) => {
      if (this.child.exitCode !== null) return done();
      const timer = setTimeout(() => {
        this.child.kill();
        done();
      }, 2_000);
      this.child.once('exit', () => {
        clearTimeout(timer);
        done();
      });
    });
  }
}
