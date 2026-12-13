import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chunkFile, extractSymbols, tokenize } from './parse.js';
import {
  CodeIndexService,
  findChunks,
  formatRepoMap,
  rankFiles,
} from './service.js';
import { createWorkspaceService } from '../workspace/service.js';
import { createCodeFindTool, createCodeMapTool } from '../tools/code/map.js';

const names = (path: string, src: string) =>
  extractSymbols(path, src.split('\n')).map(
    (s) => `${s.kind} ${s.name}${s.exported ? '' : ' (private)'}`,
  );

describe('extractSymbols', () => {
  it('reads TypeScript definitions, not calls', () => {
    expect(
      names(
        'a.ts',
        [
          'export async function refreshToken(id: string) {',
          'export class TokenStore {',
          '  async save(token: string): Promise<void> {',
          '    expect(token).toBe(1);',
          '    if (x) {',
          '  }',
          '}',
          'export interface Token { id: string }',
          'export type Id = string;',
          'export const parse = (s: string) => s;',
          'const LIMIT = 5;',
          'export enum Mode { A }',
        ].join('\n'),
      ),
    ).toEqual([
      'function refreshToken',
      'class TokenStore',
      'method save (private)',
      'interface Token',
      'type Id',
      'function parse',
      'const LIMIT (private)',
      'enum Mode',
    ]);
  });

  it('reads Python, Go and Rust', () => {
    expect(
      names(
        'a.py',
        'class Store:\n    def save(self):\ndef _helper():\nasync def fetch():',
      ),
    ).toEqual([
      'class Store',
      'method save (private)',
      'function _helper (private)',
      'function fetch',
    ]);
    expect(
      names(
        'a.go',
        'func (s *Store) Save() {\nfunc helper() {\ntype Store struct {',
      ),
    ).toEqual(['method Save', 'function helper (private)', 'class Store']);
    expect(
      names(
        'a.rs',
        'pub fn run() {\nfn inner() {\npub struct Cfg {\npub trait Tool {',
      ),
    ).toEqual([
      'function run',
      'function inner (private)',
      'class Cfg',
      'interface Tool',
    ]);
  });
});

describe('tokenize and chunks', () => {
  it('splits names into words and evens out plurals', () => {
    expect(
      tokenize('refreshAuthTokens HTTPServer parse_webhook_signature'),
    ).toEqual([
      'refresh',
      'auth',
      'token',
      'http',
      'server',
      'parse',
      'webhook',
      'signature',
    ]);
  });

  it('cuts files at top-level definitions', () => {
    const lines = ['import x;', 'function a() {', '}', 'function b() {', '}'];
    const chunks = chunkFile('src/x.ts', lines, extractSymbols('x.ts', lines));
    expect(chunks.map((c) => [c.startLine, c.endLine, c.symbol])).toEqual([
      [1, 1, undefined],
      [2, 3, 'a'],
      [4, 5, 'b'],
    ]);
  });
});

let base: string;
let ws: string;
const write = (p: string, text: string) => {
  mkdirSync(join(ws, p, '..'), { recursive: true });
  writeFileSync(join(ws, p), text);
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'aidy-index-'));
  ws = join(base, 'ws', 'agent1');
  write(
    'app/src/auth/token.ts',
    [
      'export class TokenStore {',
      '  get(id: string) {',
      '    return id;',
      '  }',
      '}',
      'export async function refreshExpiredToken(store: TokenStore) {',
      '  // ask the oauth server for a new access token',
      '  return store;',
      '}',
    ].join('\n'),
  );
  write(
    'app/src/billing/invoice.ts',
    'export function createInvoice(total: number) {\n  return total;\n}\n',
  );
  write(
    'app/src/api.ts',
    "import { TokenStore, refreshExpiredToken } from './auth/token';\nexport function handle(s: TokenStore) {\n  return refreshExpiredToken(s);\n}\n",
  );
  write(
    'app/src/auth/token.test.ts',
    "describe('refresh expired token', () => {\n  it('refreshes the token', () => {});\n});\n",
  );
  write(
    'app/node_modules/dep/index.js',
    'export function refreshExpiredToken() {}\n',
  );
  write('app/dist/bundle.min.js', 'x'.repeat(10));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('CodeIndexService', () => {
  it('indexes source files, skipping dependencies and builds, and reuses unchanged ones', async () => {
    const index = new CodeIndexService();
    const first = await index.index(join(ws, 'app'));
    expect(first.files.map((f) => f.path)).toEqual([
      'src/api.ts',
      'src/auth/token.test.ts',
      'src/auth/token.ts',
      'src/billing/invoice.ts',
    ]);
    const again = await index.index(join(ws, 'app'));
    expect(again.files[2]).toBe(first.files[2]);
  });

  it('ranks the file the rest of the code uses first', async () => {
    const { files } = await new CodeIndexService().index(join(ws, 'app'));
    expect(rankFiles(files)[0]?.file.path).toBe('src/auth/token.ts');
    const map = formatRepoMap(files, false);
    expect(map).toContain(
      'src/auth/token.ts\n  class TokenStore:1  function refreshExpiredToken:6  methods: get',
    );
  });

  it('finds code by description, ahead of its tests', async () => {
    const { files } = await new CodeIndexService().index(join(ws, 'app'));
    const hits = findChunks(files, 'how is an expired oauth token refreshed');
    expect(hits[0]).toMatchObject({
      path: 'src/auth/token.ts',
      symbol: 'refreshExpiredToken',
    });
    expect(hits.findIndex((h) => h.path.endsWith('.test.ts'))).toBeGreaterThan(
      0,
    );
    expect(findChunks(files, 'the of and')).toEqual([]);
  });
});

describe('code_map and code_find tools', () => {
  it('work inside the workspace and refuse outside it', async () => {
    const workspace = createWorkspaceService({ baseDir: join(base, 'ws') });
    const index = new CodeIndexService();
    const ctx = { agentId: 'agent1' };
    const map = await createCodeMapTool(workspace, index).execute(
      { path: 'app' },
      ctx,
    );
    expect(map.ok && map.content).toContain('4 files, most-used first');
    const find = await createCodeFindTool(workspace, index).execute(
      { query: 'create an invoice', path: 'app' },
      ctx,
    );
    expect(find.ok && find.content).toContain(
      'src/billing/invoice.ts:1-3 (createInvoice)',
    );
    expect(find.ok && find.content).toContain(
      '    1  export function createInvoice',
    );
    const outside = await createCodeMapTool(workspace, index).execute(
      { path: '../..' },
      ctx,
    );
    expect(outside.ok).toBe(false);
  });
});
