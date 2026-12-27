/**
 * Interactive UI the agent can render inside the chat (render_ui tool).
 *
 * The spec is plain data: the web app maps each node type onto its own
 * components, so the agent never ships markup or script. Every limit below
 * exists because the spec is model-authored and therefore untrusted.
 */
import { z } from 'zod';

export const UI_LIMITS = {
  maxNodes: 60,
  maxDepth: 4,
  maxFields: 20,
  maxRows: 200,
  maxColumns: 12,
  maxPoints: 60,
  maxOptions: 30,
  maxText: 4000,
} as const;

export type UiCell = string | number | boolean | null;

export type UiField = {
  name: string;
  label: string;
  kind: 'text' | 'textarea' | 'number' | 'select' | 'switch' | 'date';
  options?: string[];
  required?: boolean;
  placeholder?: string;
  default?: string | number | boolean;
};

export type UiNode =
  | { type: 'text'; text: string; tone?: 'default' | 'muted' | 'heading' }
  | { type: 'stat'; label: string; value: string; hint?: string }
  | { type: 'form'; fields: UiField[]; submitLabel?: string }
  | {
      type: 'approval';
      summary?: string;
      approveLabel?: string;
      rejectLabel?: string;
      /** Shows a third button that approves with `always: true`. */
      alwaysLabel?: string;
      allowComment?: boolean;
    }
  | {
      type: 'table';
      columns: { key: string; label: string }[];
      rows: Record<string, UiCell>[];
      selectable?: boolean;
      submitLabel?: string;
    }
  | {
      type: 'chart';
      kind: 'bar' | 'line';
      points: { label: string; value: number }[];
    }
  | {
      type: 'plan';
      summary?: string;
      steps: UiPlanStep[];
    }
  | { type: 'checklist'; items: UiChecklistItem[] }
  | { type: 'stack'; children: UiNode[] };

export type UiPlanStep = {
  key: string;
  title: string;
  detail?: string;
  /** Keys of the steps that come first. */
  after?: string[];
};

export type UiChecklistItem = {
  label: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped';
};

export type UiSpec = {
  id: string;
  title?: string;
  root: UiNode;
};

/** What the user sent back. Rendered into the follow-up user message. */
export type UiResponse = {
  uiId: string;
  action: 'submit' | 'approve' | 'reject' | 'select' | 'dismiss';
  values?: Record<string, string | number | boolean>;
  selectedRows?: Record<string, UiCell>[];
  comment?: string;
};

const text = z.string().max(UI_LIMITS.maxText);
const cell = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

const fieldSchema: z.ZodType<UiField> = z.object({
  name: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, 'field name must be an identifier'),
  label: z.string().max(120),
  kind: z.enum(['text', 'textarea', 'number', 'select', 'switch', 'date']),
  options: z.array(z.string().max(120)).max(UI_LIMITS.maxOptions).optional(),
  required: z.boolean().optional(),
  placeholder: z.string().max(200).optional(),
  default: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
}) as z.ZodType<UiField>;

const nodeSchema: z.ZodType<UiNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('text'),
      text,
      tone: z.enum(['default', 'muted', 'heading']).optional(),
    }),
    z.object({
      type: z.literal('stat'),
      label: z.string().max(120),
      value: z.string().max(120),
      hint: z.string().max(200).optional(),
    }),
    z.object({
      type: z.literal('form'),
      fields: z.array(fieldSchema).min(1).max(UI_LIMITS.maxFields),
      submitLabel: z.string().max(60).optional(),
    }),
    z.object({
      type: z.literal('approval'),
      summary: text.optional(),
      approveLabel: z.string().max(60).optional(),
      rejectLabel: z.string().max(60).optional(),
      alwaysLabel: z.string().max(120).optional(),
      allowComment: z.boolean().optional(),
    }),
    z.object({
      type: z.literal('table'),
      columns: z
        .array(
          z.object({
            key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
            label: z.string().max(120),
          }),
        )
        .min(1)
        .max(UI_LIMITS.maxColumns),
      rows: z.array(z.record(z.string(), cell)).max(UI_LIMITS.maxRows),
      selectable: z.boolean().optional(),
      submitLabel: z.string().max(60).optional(),
    }),
    z.object({
      type: z.literal('chart'),
      kind: z.enum(['bar', 'line']),
      points: z
        .array(z.object({ label: z.string().max(60), value: z.number() }))
        .min(1)
        .max(UI_LIMITS.maxPoints),
    }),
    z.object({
      type: z.literal('plan'),
      summary: text.optional(),
      steps: z
        .array(
          z.object({
            key: z.string().max(40),
            title: z.string().max(120),
            detail: z.string().max(1000).optional(),
            after: z.array(z.string().max(40)).max(20).optional(),
          }),
        )
        .min(1)
        .max(20),
    }),
    z.object({
      type: z.literal('checklist'),
      items: z
        .array(
          z.object({
            label: z.string().max(120),
            status: z.enum(['pending', 'in_progress', 'done', 'skipped']),
          }),
        )
        .min(1)
        .max(20),
    }),
    z.object({
      type: z.literal('stack'),
      children: z.lazy(() => z.array(nodeSchema).min(1)),
    }),
  ]),
) as z.ZodType<UiNode>;

export const UiSpecSchema: z.ZodType<UiSpec> = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'id must be a short slug'),
  title: z.string().max(120).optional(),
  root: nodeSchema,
}) as z.ZodType<UiSpec>;

function measure(
  node: UiNode,
  depth: number,
): { nodes: number; depth: number } {
  if (node.type !== 'stack') return { nodes: 1, depth };
  return node.children.reduce(
    (acc, child) => {
      const m = measure(child, depth + 1);
      return {
        nodes: acc.nodes + m.nodes,
        depth: Math.max(acc.depth, m.depth),
      };
    },
    { nodes: 1, depth },
  );
}

export type UiSpecParseResult =
  | { ok: true; spec: UiSpec }
  | { ok: false; error: string };

/** Validates model-authored input, including the size and depth caps. */
export function parseUiSpec(input: unknown): UiSpecParseResult {
  const parsed = UiSpecSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join('.') || 'spec';
    return { ok: false, error: `${where}: ${issue?.message ?? 'invalid'}` };
  }
  const { nodes, depth } = measure(parsed.data.root, 1);
  if (nodes > UI_LIMITS.maxNodes) {
    return { ok: false, error: `too many nodes (max ${UI_LIMITS.maxNodes})` };
  }
  if (depth > UI_LIMITS.maxDepth) {
    return { ok: false, error: `nested too deep (max ${UI_LIMITS.maxDepth})` };
  }
  return { ok: true, spec: parsed.data };
}

/** Props of the web component that draws a UiSpec. */
export type UiCardProps = {
  spec: UiSpec;
  /** Draws the card without letting the user act (history, answered). */
  readOnly?: boolean;
  onRespond?: (response: UiResponse) => void;
  onDismiss?: () => void;
};

const SCALAR = (v: unknown): string =>
  typeof v === 'string' ? v : JSON.stringify(v);

/** Turns the user's answer into the follow-up message the agent will read. */
export function formatUiResponse(spec: UiSpec, response: UiResponse): string {
  const label = spec.title ?? spec.id;
  const lines: string[] = [];
  const verb =
    response.action === 'approve'
      ? 'Approved'
      : response.action === 'reject'
        ? 'Rejected'
        : response.action === 'dismiss'
          ? 'Dismissed'
          : 'Submitted';
  lines.push(`${verb} "${label}" (ui:${spec.id}).`);
  if (response.values && Object.keys(response.values).length > 0) {
    for (const [k, v] of Object.entries(response.values)) {
      lines.push(`- ${k}: ${SCALAR(v)}`);
    }
  }
  if (response.selectedRows) {
    lines.push(`Selected rows (${response.selectedRows.length}):`);
    for (const row of response.selectedRows) lines.push(`- ${SCALAR(row)}`);
  }
  if (response.comment) lines.push(`Comment: ${response.comment}`);
  return lines.join('\n');
}

/** Reads the spec back out of a persisted render_ui tool message. */
export function parseUiInterrupt(content: string): UiSpec | undefined {
  if (!content.includes('INTERRUPT_UI')) return undefined;
  try {
    const data: unknown = JSON.parse(content);
    if (typeof data !== 'object' || data === null) return undefined;
    const record = data as { _type?: unknown; ui?: unknown };
    if (record._type !== 'INTERRUPT_UI') return undefined;
    const parsed = parseUiSpec(record.ui);
    return parsed.ok ? parsed.spec : undefined;
  } catch {
    return undefined;
  }
}

/** A live (non-blocking) widget, or a newer version of one. */
export type UiWidgetMessage = {
  kind: 'widget' | 'update';
  spec: UiSpec;
};

/** Reads a persisted render_ui (live) / update_ui tool message. */
export function parseUiWidget(content: string): UiWidgetMessage | undefined {
  if (!content.includes('UI_WIDGET') && !content.includes('UI_UPDATE')) {
    return undefined;
  }
  try {
    const data: unknown = JSON.parse(content);
    if (typeof data !== 'object' || data === null) return undefined;
    const record = data as { _type?: unknown; ui?: unknown };
    if (record._type !== 'UI_WIDGET' && record._type !== 'UI_UPDATE') {
      return undefined;
    }
    const parsed = parseUiSpec(record.ui);
    if (!parsed.ok) return undefined;
    return {
      kind: record._type === 'UI_WIDGET' ? 'widget' : 'update',
      spec: parsed.spec,
    };
  } catch {
    return undefined;
  }
}

/**
 * Indexes of widget messages that a later message with the same id replaced.
 * Only the newest version of each widget is drawn in full.
 */
export function supersededWidgets(contents: readonly string[]): Set<number> {
  const latest = new Map<string, number>();
  const widgets: { index: number; id: string }[] = [];
  contents.forEach((content, index) => {
    const w = parseUiWidget(content);
    if (!w) return;
    widgets.push({ index, id: w.spec.id });
    latest.set(w.spec.id, index);
  });
  return new Set(
    widgets.filter((w) => latest.get(w.id) !== w.index).map((w) => w.index),
  );
}

export const APP_LIMITS = {
  maxHtml: 60_000,
  minHeight: 120,
  maxHeight: 800,
  defaultHeight: 360,
  maxSubmitChars: 20_000,
} as const;

/** A one-off custom app (HTML/CSS/JS) the agent shows in a locked-down frame. */
export type AppSpec = {
  id: string;
  title?: string;
  html: string;
  height?: number;
};

export const AppSpecSchema: z.ZodType<AppSpec> = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'id must be a short slug'),
  title: z.string().max(120).optional(),
  html: z.string().min(1).max(APP_LIMITS.maxHtml),
  height: z
    .number()
    .int()
    .min(APP_LIMITS.minHeight)
    .max(APP_LIMITS.maxHeight)
    .optional(),
}) as z.ZodType<AppSpec>;

export type AppSpecParseResult =
  | { ok: true; spec: AppSpec }
  | { ok: false; error: string };

export function parseAppSpec(input: unknown): AppSpecParseResult {
  const parsed = AppSpecSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join('.') || 'spec';
    return { ok: false, error: `${where}: ${issue?.message ?? 'invalid'}` };
  }
  return { ok: true, spec: parsed.data };
}

/** Reads the app back out of a persisted render_app tool message. */
export function parseAppInterrupt(content: string): AppSpec | undefined {
  if (!content.includes('INTERRUPT_APP')) return undefined;
  try {
    const data: unknown = JSON.parse(content);
    if (typeof data !== 'object' || data === null) return undefined;
    const record = data as { _type?: unknown; app?: unknown };
    if (record._type !== 'INTERRUPT_APP') return undefined;
    const parsed = parseAppSpec(record.app);
    return parsed.ok ? parsed.spec : undefined;
  } catch {
    return undefined;
  }
}

/** Props of the web component that hosts an AppSpec. */
export type AppFrameProps = {
  spec: AppSpec;
  onSubmit: (data: unknown) => void;
  /** Asks the agent to turn this app into a permanent addon. */
  onSave?: () => void;
  onDismiss?: () => void;
};

/** Turns what the app submitted into the follow-up message for the agent. */
export function formatAppResponse(spec: AppSpec, data: unknown): string {
  let json = JSON.stringify(data) ?? 'null';
  if (json.length > APP_LIMITS.maxSubmitChars) {
    json = `${json.slice(0, APP_LIMITS.maxSubmitChars)}… (truncated)`;
  }
  return `Submitted app "${spec.title ?? spec.id}" (app:${spec.id}).\n${json}`;
}

/** The message the "Save as addon" button sends to the agent. */
export function formatSaveAppRequest(spec: AppSpec): string {
  return [
    `Save the app "${spec.title ?? spec.id}" (app:${spec.id}) as a permanent addon using addon_create.`,
    'Reuse its UI and logic, but replace aidy.submit(...) with the Aidy SDK: keep anything the user enters with sdk.storage.* (declare the tables), or use another SDK call if that fits better.',
    'Pick a clear id and name, and request only the permissions it needs.',
  ].join('\n');
}
