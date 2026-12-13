import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  codeChecksKey,
  detectProjectChecks,
  findProjectRoot,
  resolveCodeChecks,
} from './detect.js';

let ws: string;

function file(path: string, content = ''): void {
  const full = join(ws, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), 'aidy-checks-'));
});
afterEach(() => rmSync(ws, { recursive: true, force: true }));

describe('findProjectRoot', () => {
  it('finds the nearest manifest above a changed file', () => {
    file('repo/package.json', '{}');
    file('repo/src/a.ts');
    expect(findProjectRoot(ws, 'repo/src/a.ts')).toBe(join(ws, 'repo'));
    expect(findProjectRoot(ws, 'repo')).toBe(join(ws, 'repo'));
  });

  it('never leaves the workspace', () => {
    file('loose/a.ts');
    expect(findProjectRoot(ws, 'loose/a.ts')).toBeUndefined();
    expect(findProjectRoot(ws, '../elsewhere/a.ts')).toBeUndefined();
  });
});

describe('detectProjectChecks', () => {
  it('uses package.json scripts with the lockfile package manager', () => {
    file(
      'app/package.json',
      JSON.stringify({
        scripts: { typecheck: 'tsc', lint: 'eslint .', test: 'vitest' },
      }),
    );
    file('pnpm-lock.yaml');
    expect(detectProjectChecks(ws, join(ws, 'app'))).toEqual([
      { kind: 'typecheck', command: 'pnpm run typecheck', cwd: 'app' },
      { kind: 'lint', command: 'pnpm run lint', cwd: 'app' },
      { kind: 'test', command: 'pnpm test', cwd: 'app' },
    ]);
  });

  it('falls back to tsc --noEmit for a tsconfig without a script', () => {
    file('package.json', '{"name":"x"}');
    file('tsconfig.json', '{}');
    file('package-lock.json', '{}');
    expect(detectProjectChecks(ws, ws)).toEqual([
      { kind: 'typecheck', command: 'npx tsc --noEmit', cwd: '.' },
    ]);
  });

  it('detects Python, Rust and Go projects', () => {
    file('py/pyproject.toml', '[tool.ruff]\n[tool.mypy]\n');
    file('py/tests/test_a.py');
    expect(
      detectProjectChecks(ws, join(ws, 'py')).map((c) => c.command),
    ).toEqual(['mypy .', 'ruff check .', 'pytest -q']);

    file('rs/Cargo.toml', '[package]');
    expect(detectProjectChecks(ws, join(ws, 'rs')).map((c) => c.kind)).toEqual([
      'typecheck',
      'test',
    ]);

    file('go/go.mod', 'module x');
    expect(
      detectProjectChecks(ws, join(ws, 'go')).map((c) => c.command),
    ).toEqual(['go build ./...', 'go vet ./...', 'go test ./...']);
  });
});

describe('resolveCodeChecks', () => {
  it('checks each changed project once, filtered to the kinds asked', () => {
    file('a/package.json', '{"scripts":{"lint":"x","test":"y"}}');
    file('b/go.mod', 'module b');
    const checks = resolveCodeChecks({
      workspaceRoot: ws,
      paths: ['a/x.ts', 'a/y.ts', 'b/main.go'],
      include: ['typecheck', 'lint'],
    });
    expect(checks.map((c) => `${c.cwd}: ${c.command}`)).toEqual([
      'a: npm run lint',
      'b: go build ./...',
      'b: go vet ./...',
    ]);
  });

  it('uses the commands configured on the agent instead', () => {
    file('package.json', '{"scripts":{"lint":"x"}}');
    const checks = resolveCodeChecks({
      workspaceRoot: ws,
      paths: ['src/a.ts'],
      config: {
        commands: [
          { kind: 'typecheck', command: 'make types' },
          { kind: 'test', command: 'make test', cwd: 'app' },
        ],
      },
      include: ['typecheck', 'lint'],
    });
    expect(checks).toEqual([
      { kind: 'typecheck', command: 'make types', cwd: '.' },
    ]);
  });

  it('keys a command set the same whatever the order', () => {
    const a = { kind: 'lint' as const, command: 'x', cwd: '.' };
    const b = { kind: 'typecheck' as const, command: 'y', cwd: 'app' };
    expect(codeChecksKey([a, b])).toBe(codeChecksKey([b, a]));
    expect(codeChecksKey([a])).not.toBe(codeChecksKey([a, b]));
  });
});
