import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../tools/code/ripgrep.js', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../tools/code/ripgrep.js')>();
  return {
    ...real,
    runRipgrep: async () => {
      throw new real.RipgrepNotFoundError();
    },
  };
});

const { CodeIndexService } = await import('./service.js');

let base: string | undefined;
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

describe('CodeIndexService without ripgrep', () => {
  it('walks the folder itself, skipping dependencies and builds', async () => {
    base = mkdtempSync(join(tmpdir(), 'aidy-index-norg-'));
    const write = (p: string) => {
      mkdirSync(join(base!, p, '..'), { recursive: true });
      writeFileSync(join(base!, p), 'export function a() {\n  return 1;\n}\n');
    };
    write('src/a.ts');
    write('src/deep/b.py');
    write('node_modules/x/index.js');
    write('dist/out.js');
    write('src/vendor.min.js');
    const { files } = await new CodeIndexService().index(base);
    expect(files.map((f) => f.path)).toEqual(['src/a.ts', 'src/deep/b.py']);
  });
});
