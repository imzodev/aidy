import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CodeCheckCommand } from '@aidyagent/shared-types';
import { createExecService, type ExecService } from '../exec/service.js';
import {
  extractDiagnostics,
  formatCodeCheckReport,
  runCodeChecks,
} from './run.js';

describe('extractDiagnostics', () => {
  it('keeps tsc error locations and drops the noise', () => {
    const out = [
      '> app@1.0.0 typecheck',
      '> tsc --noEmit',
      '',
      "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/b.ts:3:1 - error TS2304: Cannot find name 'foo'.",
      'Found 2 errors in 2 files.',
    ].join('\n');
    const { lines } = extractDiagnostics(out);
    expect(lines).toEqual([
      "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/b.ts:3:1 - error TS2304: Cannot find name 'foo'.",
      'Found 2 errors in 2 files.',
    ]);
  });

  it('reads eslint, ruff and cargo output', () => {
    expect(
      extractDiagnostics(
        '/w/src/a.ts\n  4:7  error  no-unused-vars\n✖ 1 problem',
      ).lines,
    ).toContain('✖ 1 problem');
    expect(
      extractDiagnostics('app/x.py:4:1: F401 `os` imported but unused').lines,
    ).toHaveLength(1);
    expect(
      extractDiagnostics(
        'error[E0308]: mismatched types\n  --> src/main.rs:3:9\n',
      ).lines,
    ).toEqual(['error[E0308]: mismatched types', '  --> src/main.rs:3:9']);
  });

  it('strips colours, falls back to the tail, and caps the size', () => {
    expect(extractDiagnostics('\u001b[31mboom\u001b[0m').lines).toEqual([
      'boom',
    ]);
    const many = Array.from({ length: 100 }, (_, i) => `a.ts:${i}:1 error`);
    const { lines, truncated } = extractDiagnostics(many.join('\n'));
    expect(lines).toHaveLength(40);
    expect(truncated).toBe(true);
  });
});

const fakeExec = (exitCodes: Record<string, number>, order: string[] = []) =>
  ({
    run: vi.fn(async (command: string) => {
      order.push(`start ${command}`);
      await new Promise((r) => setTimeout(r, 5));
      order.push(`end ${command}`);
      const exitCode = exitCodes[command] ?? 0;
      return {
        stdout: exitCode ? `src/a.ts:1:1 error in ${command}` : '',
        stderr: '',
        exitCode,
        timedOut: false,
      };
    }),
  }) as unknown as ExecService;

describe('runCodeChecks', () => {
  const checks: CodeCheckCommand[] = [
    { kind: 'test', command: 'test', cwd: '.' },
    { kind: 'typecheck', command: 'types', cwd: '.' },
    { kind: 'lint', command: 'lint', cwd: 'app' },
  ];

  it('runs typecheck and lint together, then tests', async () => {
    const order: string[] = [];
    await runCodeChecks(fakeExec({}, order), '/ws', checks);
    expect(order.slice(0, 2).sort()).toEqual(['start lint', 'start types']);
    expect(order.at(-2)).toBe('start test');
  });

  it('passes the long timeout and the workspace as the only writable root', async () => {
    const exec = fakeExec({});
    await runCodeChecks(exec, '/ws', [checks[1]!]);
    expect(exec.run).toHaveBeenCalledWith(
      'types',
      expect.any(String),
      expect.objectContaining({ writableRoot: '/ws', timeoutMs: 180_000 }),
    );
  });

  it('reports failures with their diagnostics', async () => {
    const results = await runCodeChecks(fakeExec({ lint: 1 }), '/ws', checks);
    const report = formatCodeCheckReport(results);
    expect(report).toContain('1 of 3 checks failed.');
    expect(report).toContain('✗ lint: lint (in app) — exit code 1');
    expect(report).toContain('src/a.ts:1:1 error in lint');
    expect(report).toContain('✓ typecheck: types');
  });
});

describe('runCodeChecks with a real project', () => {
  it('fails, then passes once the script is fixed', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'aidy-checks-run-'));
    try {
      const exec = createExecService({ sandbox: 'off' });
      const check: CodeCheckCommand = {
        kind: 'typecheck',
        command: 'node check.js',
        cwd: '.',
      };
      writeFileSync(
        join(ws, 'check.js'),
        "console.error('src/a.ts:1:1 error TS1: broken'); process.exit(1);",
      );
      const [failed] = await runCodeChecks(exec, ws, [check]);
      expect(failed?.ok).toBe(false);
      expect(failed?.diagnostics).toEqual(['src/a.ts:1:1 error TS1: broken']);

      writeFileSync(join(ws, 'check.js'), 'process.exit(0);');
      const [passed] = await runCodeChecks(exec, ws, [check]);
      expect(passed?.ok).toBe(true);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
