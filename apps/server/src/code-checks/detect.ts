import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  AgentCodeChecks,
  CodeCheckCommand,
  CodeCheckKind,
  NodePackageManager,
} from '@aidyagent/shared-types';

const MANIFESTS = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod'];

/** `relative()` as forward slashes, with '.' for the root itself. */
function rel(root: string, path: string): string {
  const r = relative(root, path).split(sep).join('/');
  return r === '' ? '.' : r;
}

function isInside(root: string, path: string): boolean {
  const r = relative(root, path);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The nearest folder at or above `path` (a file or folder inside the
 * workspace) that holds a project manifest. Never goes above the workspace.
 */
export function findProjectRoot(
  workspaceRoot: string,
  path: string,
): string | undefined {
  const root = resolve(workspaceRoot);
  let dir = resolve(root, path);
  if (!isInside(root, dir)) return undefined;
  // A changed file (or one since deleted) starts the search at its folder.
  if (!isDirectory(dir)) dir = dirname(dir);
  for (;;) {
    if (MANIFESTS.some((m) => existsSync(join(dir, m)))) return dir;
    if (dir === root) return undefined;
    const parent = dirname(dir);
    if (parent === dir || !isInside(root, parent)) return undefined;
    dir = parent;
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** The package manager a Node project uses, from its lockfile. */
export function detectPackageManager(
  projectDir: string,
  workspaceRoot: string,
): NodePackageManager {
  // A monorepo keeps its lockfile at the top, so look up to the workspace.
  let dir = projectDir;
  for (;;) {
    if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
    if (existsSync(join(dir, 'yarn.lock'))) return 'yarn';
    if (
      existsSync(join(dir, 'bun.lockb')) ||
      existsSync(join(dir, 'bun.lock'))
    ) {
      return 'bun';
    }
    if (existsSync(join(dir, 'package-lock.json'))) return 'npm';
    const parent = dirname(dir);
    if (parent === dir || !isInside(workspaceRoot, parent)) return 'npm';
    dir = parent;
  }
}

function nodeChecks(
  dir: string,
  workspaceRoot: string,
): Array<{ kind: CodeCheckKind; command: string }> {
  const text = readText(join(dir, 'package.json'));
  let scripts: Record<string, unknown> = {};
  try {
    const pkg: unknown = text ? JSON.parse(text) : {};
    const s =
      typeof pkg === 'object' && pkg !== null
        ? (pkg as { scripts?: unknown }).scripts
        : undefined;
    if (typeof s === 'object' && s !== null) {
      scripts = s as Record<string, unknown>;
    }
  } catch {
    // A broken package.json is itself something the agent should see; the
    // typecheck below (if any) will report it.
  }
  const pm = detectPackageManager(dir, workspaceRoot);
  const run = (script: string) =>
    pm === 'npm' ? `npm run ${script}` : `${pm} run ${script}`;
  const has = (name: string) => typeof scripts[name] === 'string';
  const out: Array<{ kind: CodeCheckKind; command: string }> = [];
  const typecheckScript = [
    'typecheck',
    'type-check',
    'check-types',
    'tsc',
  ].find(has);
  if (typecheckScript) {
    out.push({ kind: 'typecheck', command: run(typecheckScript) });
  } else if (existsSync(join(dir, 'tsconfig.json'))) {
    out.push({
      kind: 'typecheck',
      command: pm === 'npm' ? 'npx tsc --noEmit' : `${pm} exec tsc --noEmit`,
    });
  }
  if (has('lint')) out.push({ kind: 'lint', command: run('lint') });
  if (has('test')) {
    out.push({
      kind: 'test',
      command: pm === 'npm' ? 'npm test' : `${pm} test`,
    });
  }
  return out;
}

function pythonChecks(
  dir: string,
): Array<{ kind: CodeCheckKind; command: string }> {
  const pyproject = readText(join(dir, 'pyproject.toml')) ?? '';
  const out: Array<{ kind: CodeCheckKind; command: string }> = [];
  if (/\[tool\.mypy\]/.test(pyproject) || existsSync(join(dir, 'mypy.ini'))) {
    out.push({ kind: 'typecheck', command: 'mypy .' });
  }
  if (/\[tool\.ruff/.test(pyproject) || existsSync(join(dir, 'ruff.toml'))) {
    out.push({ kind: 'lint', command: 'ruff check .' });
  }
  if (
    /\[tool\.pytest/.test(pyproject) ||
    existsSync(join(dir, 'pytest.ini')) ||
    existsSync(join(dir, 'tests'))
  ) {
    out.push({ kind: 'test', command: 'pytest -q' });
  }
  return out;
}

function rustChecks(
  dir: string,
): Array<{ kind: CodeCheckKind; command: string }> {
  const out: Array<{ kind: CodeCheckKind; command: string }> = [
    { kind: 'typecheck', command: 'cargo check --quiet' },
  ];
  if (
    existsSync(join(dir, 'clippy.toml')) ||
    existsSync(join(dir, '.clippy.toml'))
  ) {
    out.push({ kind: 'lint', command: 'cargo clippy --quiet' });
  }
  out.push({ kind: 'test', command: 'cargo test --quiet' });
  return out;
}

function goChecks(): Array<{ kind: CodeCheckKind; command: string }> {
  return [
    { kind: 'typecheck', command: 'go build ./...' },
    { kind: 'lint', command: 'go vet ./...' },
    { kind: 'test', command: 'go test ./...' },
  ];
}

/** The checks a project folder supports, detected from its manifests. */
export function detectProjectChecks(
  workspaceRoot: string,
  projectDir: string,
): CodeCheckCommand[] {
  const cwd = rel(workspaceRoot, projectDir);
  const found: Array<{ kind: CodeCheckKind; command: string }> = [];
  if (existsSync(join(projectDir, 'package.json'))) {
    found.push(...nodeChecks(projectDir, workspaceRoot));
  } else if (existsSync(join(projectDir, 'pyproject.toml'))) {
    found.push(...pythonChecks(projectDir));
  } else if (existsSync(join(projectDir, 'Cargo.toml'))) {
    found.push(...rustChecks(projectDir));
  } else if (existsSync(join(projectDir, 'go.mod'))) {
    found.push(...goChecks());
  }
  return found.map((c) => ({ ...c, cwd }));
}

/**
 * The checks to run for the given changed paths (or `path`), honoring the
 * agent's configured commands, and filtered to `include`.
 */
export function resolveCodeChecks(params: {
  workspaceRoot: string;
  paths: readonly string[];
  config?: AgentCodeChecks | undefined;
  include: readonly CodeCheckKind[];
}): CodeCheckCommand[] {
  const { workspaceRoot, config, include } = params;
  let commands: CodeCheckCommand[];
  if (config?.commands?.length) {
    commands = config.commands.map((c) => ({
      kind: c.kind,
      command: c.command,
      cwd: c.cwd ?? '.',
    }));
  } else {
    const roots = new Set<string>();
    for (const p of params.paths.length ? params.paths : ['.']) {
      const root = findProjectRoot(workspaceRoot, p);
      if (root) roots.add(root);
    }
    commands = [...roots].flatMap((r) => detectProjectChecks(workspaceRoot, r));
  }
  return commands.filter((c) => include.includes(c.kind));
}

/** Stable identity of a set of commands, for approvals. */
export function codeChecksKey(commands: readonly CodeCheckCommand[]): string {
  return commands
    .map((c) => `${c.cwd}\u0000${c.command}`)
    .sort()
    .join('\n');
}
