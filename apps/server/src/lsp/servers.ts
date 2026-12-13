import { createRequire } from 'node:module';
import type { LspLanguage, LspServerSpec } from '@aidyagent/shared-types';

const require = createRequire(import.meta.url);

const EXTENSIONS: Record<string, LspLanguage> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'typescript',
  jsx: 'typescript',
  mjs: 'typescript',
  cjs: 'typescript',
  py: 'python',
  pyi: 'python',
  go: 'go',
  rs: 'rust',
};

export function languageOf(path: string): LspLanguage | undefined {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? undefined : EXTENSIONS[path.slice(dot + 1).toLowerCase()];
}

/** The protocol's language id for a file, sent when it is opened. */
export function languageIdOf(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'tsx') return 'typescriptreact';
  if (ext === 'jsx') return 'javascriptreact';
  if (['js', 'mjs', 'cjs'].includes(ext)) return 'javascript';
  return languageOf(path) ?? 'plaintext';
}

/**
 * TypeScript and Python servers ship with Aidy and run on its own Node; Go
 * and Rust servers are used from PATH. Rust's build scripts and proc macros
 * are switched off so looking at code never runs it.
 */
export function serverSpec(language: LspLanguage): LspServerSpec {
  switch (language) {
    case 'typescript':
      return {
        language,
        command: process.execPath,
        args: [
          require.resolve('typescript-language-server/lib/cli.mjs'),
          '--stdio',
        ],
        rootMarkers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
        initializationOptions: {
          tsserver: { path: require.resolve('typescript/lib/tsserver.js') },
          plugins: [],
        },
        missingHint:
          'The TypeScript language server is missing from this install.',
      };
    case 'python':
      return {
        language,
        command: process.execPath,
        args: [require.resolve('pyright/langserver.index.js'), '--stdio'],
        rootMarkers: [
          'pyrightconfig.json',
          'pyproject.toml',
          'setup.py',
          'setup.cfg',
          'requirements.txt',
        ],
        missingHint: 'The Python language server is missing from this install.',
      };
    case 'go':
      return {
        language,
        command: 'gopls',
        args: [],
        rootMarkers: ['go.work', 'go.mod'],
        missingHint:
          'No Go language server here: install gopls (go install golang.org/x/tools/gopls@latest) to navigate Go code.',
      };
    case 'rust':
      return {
        language,
        command: 'rust-analyzer',
        args: [],
        rootMarkers: ['Cargo.toml'],
        initializationOptions: {
          cargo: { buildScripts: { enable: false } },
          procMacro: { enable: false },
          checkOnSave: false,
        },
        missingHint:
          'No Rust language server here: install rust-analyzer (rustup component add rust-analyzer) to navigate Rust code.',
      };
  }
}
