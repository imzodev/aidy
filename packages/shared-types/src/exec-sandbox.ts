/**
 * OS sandbox for agent shell commands. `auto` sandboxes where the host
 * supports it and otherwise runs unsandboxed with a warning; `required`
 * refuses to run without one; `off` never sandboxes.
 */
export const EXEC_SANDBOX_MODES = ['auto', 'required', 'off'] as const;
export type ExecSandboxMode = (typeof EXEC_SANDBOX_MODES)[number];

/** What the host offers: bubblewrap (Linux), seatbelt (macOS), or nothing. */
export type ExecSandboxKind = 'bwrap' | 'seatbelt' | 'none';
