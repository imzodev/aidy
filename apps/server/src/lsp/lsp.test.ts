import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkspaceService } from '../workspace/service.js';
import { createCodeNavTool, columnOf } from '../tools/code/nav.js';
import { LspService } from './service.js';
import { languageOf } from './servers.js';

describe('columnOf and languageOf', () => {
  it('finds the named word, not a longer one containing it', () => {
    expect(columnOf('const tokenStore = token(x);', 'token')).toBe(19);
    expect(columnOf('  return refresh(a)', 'refresh')).toBe(9);
    expect(columnOf('const a = 1;', 'b')).toBeUndefined();
    expect(columnOf('export function refreshToken() {', undefined)).toBe(16);
  });

  it('maps files to languages', () => {
    expect(languageOf('a/b.tsx')).toBe('typescript');
    expect(languageOf('x.py')).toBe('python');
    expect(languageOf('main.go')).toBe('go');
    expect(languageOf('README.md')).toBeUndefined();
  });
});

let base: string;
let lsp: LspService;
let nav: ReturnType<typeof createCodeNavTool>;
const ctx = { agentId: 'agent1' };
const write = (p: string, text: string) => {
  const full = join(base, 'ws', 'agent1', p);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, text);
};

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'aidy-lsp-'));
  write(
    'app/tsconfig.json',
    JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }),
  );
  write(
    'app/src/token.ts',
    'export function refreshToken(id: string): number {\n  return id.length;\n}\n',
  );
  write(
    'app/src/main.ts',
    "import { refreshToken } from './token';\n\nconst n: number = refreshToken('abc');\nconst bad: string = refreshToken('x');\nexport { n, bad };\n",
  );
  write('py/pyproject.toml', '[project]\nname = "demo"\n');
  write(
    'py/util.py',
    'def greet(name: str) -> str:\n    return "hi " + name\n',
  );
  write(
    'py/main.py',
    'from util import greet\n\nprint(greet("a"))\ngreet(1)\n',
  );
  const workspace = createWorkspaceService({ baseDir: join(base, 'ws') });
  lsp = new LspService();
  nav = createCodeNavTool(workspace, lsp);
});

afterAll(async () => {
  await lsp.stopAll();
  rmSync(base, { recursive: true, force: true });
});

describe('code_nav with the bundled TypeScript server', () => {
  it('goes to a definition across files', async () => {
    const r = await nav.execute(
      {
        action: 'definition',
        path: 'app/src/main.ts',
        line: 3,
        symbol: 'refreshToken',
      },
      ctx,
    );
    expect(r.ok && r.content).toContain(
      'app/src/token.ts:1:17  export function refreshToken(id: string): number {',
    );
  }, 60_000);

  it('finds references, hover types and type errors', async () => {
    const refs = await nav.execute(
      {
        action: 'references',
        path: 'app/src/token.ts',
        line: 1,
        symbol: 'refreshToken',
      },
      ctx,
    );
    expect(refs.ok && refs.content).toContain('app/src/main.ts:3:');
    expect(refs.ok && refs.content).toContain('app/src/main.ts:4:');

    const hover = await nav.execute(
      {
        action: 'hover',
        path: 'app/src/main.ts',
        line: 3,
        symbol: 'refreshToken',
      },
      ctx,
    );
    expect(hover.ok && hover.content).toContain(
      'refreshToken(id: string): number',
    );

    const diag = await nav.execute(
      { action: 'diagnostics', path: 'app/src/main.ts' },
      ctx,
    );
    expect(diag.ok && diag.content).toMatch(
      /^4:7 error \[typescript 2322\]: Type 'number' is not assignable to type 'string'/m,
    );
  }, 60_000);

  it('sees edits made after the file was opened', async () => {
    write(
      'app/src/main.ts',
      "import { refreshToken } from './token';\nexport const n: number = refreshToken('abc');\n",
    );
    const diag = await nav.execute(
      { action: 'diagnostics', path: 'app/src/main.ts' },
      ctx,
    );
    expect(diag.ok && diag.content).toBe('No problems reported in this file.');
  }, 60_000);

  it('explains bad input', async () => {
    const missing = await nav.execute(
      {
        action: 'definition',
        path: 'app/src/token.ts',
        line: 1,
        symbol: 'nope',
      },
      ctx,
    );
    expect(!missing.ok && missing.error).toContain('"nope" isn\'t on line 1');
    const outside = await nav.execute(
      { action: 'hover', path: '../../x.ts', line: 1 },
      ctx,
    );
    expect(outside.ok).toBe(false);
    write('notes.md', '# hi\n');
    const md = await nav.execute(
      { action: 'diagnostics', path: 'notes.md' },
      ctx,
    );
    expect(!md.ok && md.error).toContain('covers TypeScript');
  });
});

describe('code_nav with the bundled Python server', () => {
  it('goes to a definition and reports type errors', async () => {
    const def = await nav.execute(
      { action: 'definition', path: 'py/main.py', line: 3, symbol: 'greet' },
      ctx,
    );
    expect(def.ok && def.content).toContain(
      'py/util.py:1:5  def greet(name: str) -> str:',
    );
    const diag = await nav.execute(
      { action: 'diagnostics', path: 'py/main.py' },
      ctx,
    );
    expect(diag.ok && diag.content).toMatch(/^4:7 error/m);
  }, 90_000);
});

const hasGopls = spawnSync('gopls', ['version']).status === 0;

describe.skipIf(hasGopls)('a language server that is not installed', () => {
  it('says how to install it', async () => {
    write('go/go.mod', 'module demo\n');
    write('go/main.go', 'package main\n\nfunc main() {}\n');
    const r = await nav.execute(
      { action: 'diagnostics', path: 'go/main.go' },
      ctx,
    );
    expect(!r.ok && r.error).toContain('install gopls');
  }, 30_000);
});
