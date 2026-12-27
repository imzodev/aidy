import { createSignal, For, Match, Show, Switch } from 'solid-js';
import {
  Circle,
  CircleCheck,
  CircleMinus,
  LoaderCircle,
  X,
} from 'lucide-solid';
import {
  TOOL_APPROVAL_ALWAYS_FIELD,
  type PlanAction,
  type UiCardProps,
  type UiCell,
  type UiField,
  type UiNode,
  type UiResponse,
} from '@aidyagent/shared-types';

type Scalar = string | number | boolean;

const inputClass =
  'w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-60';
const primaryBtn =
  'rounded-lg bg-primary px-3.5 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 transition-opacity';
const quietBtn =
  'rounded-lg border border-gray-200 dark:border-gray-700 px-3.5 py-1.5 text-sm font-medium text-text-primary hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50 transition-colors';

/**
 * Draws an agent-authored UiSpec with the app's own controls. The spec is
 * data only — nothing from it is ever inserted as HTML.
 */
export function UiCard(props: UiCardProps) {
  const [values, setValues] = createSignal<Record<string, Scalar>>(
    initialValues(props.spec.root),
  );
  const [selected, setSelected] = createSignal<Set<number>>(new Set());
  const [comment, setComment] = createSignal('');
  const [missing, setMissing] = createSignal<string[]>([]);
  const disabled = () => props.readOnly === true;

  const respond = (
    action: UiResponse['action'],
    extra: Partial<UiResponse> = {},
  ) => {
    if (action === 'submit' || action === 'approve') {
      const lacking = requiredMissing(props.spec.root, values());
      setMissing(lacking);
      if (lacking.length > 0) return;
    }
    const v = values();
    props.onRespond?.({
      uiId: props.spec.id,
      action,
      ...(Object.keys(v).length > 0 && { values: v }),
      ...(comment().trim() && { comment: comment().trim() }),
      ...extra,
    });
  };

  const setField = (name: string, value: Scalar) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    setMissing((prev) => prev.filter((n) => n !== name));
  };

  const renderNode = (node: UiNode, tableIndex = 0) => (
    <Switch>
      <Match when={node.type === 'text' && node}>
        {(n) => {
          const t = n() as Extract<UiNode, { type: 'text' }>;
          return (
            <p
              class={
                t.tone === 'heading'
                  ? 'text-base font-semibold text-text-primary'
                  : t.tone === 'muted'
                    ? 'text-xs text-text-muted'
                    : 'text-sm text-text-primary whitespace-pre-wrap'
              }
            >
              {t.text}
            </p>
          );
        }}
      </Match>
      <Match when={node.type === 'stat' && node}>
        {(n) => {
          const s = n() as Extract<UiNode, { type: 'stat' }>;
          return (
            <div class="rounded-xl bg-gray-50 dark:bg-gray-900 px-3 py-2">
              <p class="text-xs text-text-muted">{s.label}</p>
              <p class="text-xl font-semibold text-text-primary">{s.value}</p>
              <Show when={s.hint}>
                <p class="text-xs text-text-muted">{s.hint}</p>
              </Show>
            </div>
          );
        }}
      </Match>
      <Match when={node.type === 'form' && node}>
        {(n) => {
          const f = n() as Extract<UiNode, { type: 'form' }>;
          return (
            <form
              class="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                respond('submit');
              }}
            >
              <For each={f.fields}>
                {(field) => (
                  <label class="flex flex-col gap-1">
                    <span class="text-xs font-medium text-text-secondary">
                      {field.label}
                      <Show when={field.required}>
                        <span class="text-red-500"> *</span>
                      </Show>
                    </span>
                    {renderField(field)}
                    <Show when={missing().includes(field.name)}>
                      <span class="text-xs text-red-500">Required</span>
                    </Show>
                  </label>
                )}
              </For>
              <Show when={!disabled()}>
                <div>
                  <button type="submit" class={primaryBtn}>
                    {f.submitLabel ?? 'Submit'}
                  </button>
                </div>
              </Show>
            </form>
          );
        }}
      </Match>
      <Match when={node.type === 'approval' && node}>
        {(n) => {
          const a = n() as Extract<UiNode, { type: 'approval' }>;
          return (
            <div class="flex flex-col gap-2">
              <Show when={a.summary}>
                <p class="text-sm text-text-primary whitespace-pre-wrap">
                  {a.summary}
                </p>
              </Show>
              <Show when={a.allowComment}>
                <textarea
                  rows={2}
                  class={inputClass}
                  placeholder="Add a note (optional)"
                  value={comment()}
                  disabled={disabled()}
                  onInput={(e) => setComment(e.currentTarget.value)}
                />
              </Show>
              <Show when={!disabled()}>
                <div class="flex gap-2">
                  <button
                    type="button"
                    class={primaryBtn}
                    onClick={() => respond('approve')}
                  >
                    {a.approveLabel ?? 'Approve'}
                  </button>
                  <Show when={a.alwaysLabel}>
                    {(label) => (
                      <button
                        type="button"
                        class={`${quietBtn} min-w-0 truncate`}
                        title={label()}
                        onClick={() =>
                          respond('approve', {
                            values: { [TOOL_APPROVAL_ALWAYS_FIELD]: true },
                          })
                        }
                      >
                        {label()}
                      </button>
                    )}
                  </Show>
                  <button
                    type="button"
                    class={quietBtn}
                    onClick={() => respond('reject')}
                  >
                    {a.rejectLabel ?? 'Reject'}
                  </button>
                </div>
              </Show>
            </div>
          );
        }}
      </Match>
      <Match when={node.type === 'plan' && node}>
        {(n) => {
          const p = n() as Extract<UiNode, { type: 'plan' }>;
          const numberOf = (key: string) =>
            p.steps.findIndex((s) => s.key === key) + 1;
          const choose = (choice: PlanAction) =>
            respond('submit', { values: { choice } });
          return (
            <div class="flex flex-col gap-3">
              <Show when={p.summary}>
                <p class="text-sm text-text-primary whitespace-pre-wrap">
                  {p.summary}
                </p>
              </Show>
              <ol class="flex flex-col gap-2">
                <For each={p.steps}>
                  {(step, i) => (
                    <li class="flex gap-2 text-sm">
                      <span class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gray-100 dark:bg-gray-800 text-xs font-medium text-text-secondary">
                        {i() + 1}
                      </span>
                      <div class="min-w-0">
                        <p class="text-text-primary">{step.title}</p>
                        <Show when={step.detail}>
                          <p class="text-xs text-text-muted whitespace-pre-wrap">
                            {step.detail}
                          </p>
                        </Show>
                        <Show when={step.after?.length}>
                          <p class="text-xs text-text-muted">
                            After{' '}
                            {(step.after ?? [])
                              .map(numberOf)
                              .filter((x) => x > 0)
                              .join(', ')}
                          </p>
                        </Show>
                      </div>
                    </li>
                  )}
                </For>
              </ol>
              <Show when={!disabled()}>
                <textarea
                  rows={2}
                  class={inputClass}
                  placeholder="What should change? (for Keep planning)"
                  value={comment()}
                  onInput={(e) => setComment(e.currentTarget.value)}
                />
                <div class="flex flex-wrap gap-2">
                  <button
                    type="button"
                    class={primaryBtn}
                    onClick={() => choose('run_here')}
                  >
                    Run here
                  </button>
                  <button
                    type="button"
                    class={quietBtn}
                    onClick={() => choose('run_as_task')}
                  >
                    Run as a task
                  </button>
                  <button
                    type="button"
                    class={quietBtn}
                    onClick={() => choose('revise')}
                  >
                    Keep planning
                  </button>
                </div>
              </Show>
            </div>
          );
        }}
      </Match>
      <Match when={node.type === 'checklist' && node}>
        {(n) => {
          const c = n() as Extract<UiNode, { type: 'checklist' }>;
          return (
            <ul class="flex flex-col gap-1.5">
              <For each={c.items}>
                {(item) => (
                  <li class="flex items-center gap-2 text-sm">
                    <Switch>
                      <Match when={item.status === 'done'}>
                        <CircleCheck
                          size={16}
                          class="shrink-0 text-green-600"
                          aria-label="Done"
                        />
                      </Match>
                      <Match when={item.status === 'in_progress'}>
                        <LoaderCircle
                          size={16}
                          class="shrink-0 animate-spin text-primary"
                          aria-label="In progress"
                        />
                      </Match>
                      <Match when={item.status === 'skipped'}>
                        <CircleMinus
                          size={16}
                          class="shrink-0 text-text-muted"
                          aria-label="Skipped"
                        />
                      </Match>
                      <Match when={item.status === 'pending'}>
                        <Circle
                          size={16}
                          class="shrink-0 text-text-muted"
                          aria-label="Not started"
                        />
                      </Match>
                    </Switch>
                    <span
                      class={
                        item.status === 'skipped'
                          ? 'text-text-muted line-through'
                          : item.status === 'done'
                            ? 'text-text-secondary'
                            : 'text-text-primary'
                      }
                    >
                      {item.label}
                    </span>
                  </li>
                )}
              </For>
            </ul>
          );
        }}
      </Match>
      <Match when={node.type === 'table' && node}>
        {(n) => {
          const t = n() as Extract<UiNode, { type: 'table' }>;
          return (
            <div class="flex flex-col gap-2">
              <div class="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-700">
                <table class="w-full text-sm">
                  <thead class="bg-gray-50 dark:bg-gray-900 text-left text-xs text-text-muted">
                    <tr>
                      <Show when={t.selectable}>
                        <th class="w-8 px-3 py-2" />
                      </Show>
                      <For each={t.columns}>
                        {(c) => (
                          <th class="px-3 py-2 font-medium">{c.label}</th>
                        )}
                      </For>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={t.rows}>
                      {(row, i) => (
                        <tr class="border-t border-gray-100 dark:border-gray-800">
                          <Show when={t.selectable}>
                            <td class="px-3 py-1.5">
                              <input
                                type="checkbox"
                                aria-label={`Select row ${i() + 1}`}
                                disabled={disabled()}
                                checked={selected().has(
                                  rowKey(tableIndex, i()),
                                )}
                                onChange={() =>
                                  setSelected((prev) => {
                                    const next = new Set(prev);
                                    const k = rowKey(tableIndex, i());
                                    if (next.has(k)) next.delete(k);
                                    else next.add(k);
                                    return next;
                                  })
                                }
                              />
                            </td>
                          </Show>
                          <For each={t.columns}>
                            {(c) => (
                              <td class="px-3 py-1.5 text-text-primary">
                                {cellText(row[c.key])}
                              </td>
                            )}
                          </For>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
              <Show when={t.selectable && !disabled()}>
                <div>
                  <button
                    type="button"
                    class={primaryBtn}
                    disabled={selected().size === 0}
                    onClick={() =>
                      respond('select', {
                        selectedRows: t.rows.filter((_r, i) =>
                          selected().has(rowKey(tableIndex, i)),
                        ),
                      })
                    }
                  >
                    {t.submitLabel ?? 'Continue'}
                  </button>
                </div>
              </Show>
            </div>
          );
        }}
      </Match>
      <Match when={node.type === 'chart' && node}>
        {(n) => {
          const c = n() as Extract<UiNode, { type: 'chart' }>;
          return <Chart node={c} />;
        }}
      </Match>
      <Match when={node.type === 'stack' && node}>
        {(n) => {
          const s = n() as Extract<UiNode, { type: 'stack' }>;
          return (
            <div class="flex flex-col gap-3">
              <For each={s.children}>
                {(child, i) => renderNode(child, i())}
              </For>
            </div>
          );
        }}
      </Match>
    </Switch>
  );

  const renderField = (field: UiField) => {
    const current = () => values()[field.name];
    return (
      <Switch>
        <Match when={field.kind === 'textarea'}>
          <textarea
            rows={3}
            class={inputClass}
            placeholder={field.placeholder}
            disabled={disabled()}
            value={String(current() ?? '')}
            onInput={(e) => setField(field.name, e.currentTarget.value)}
          />
        </Match>
        <Match when={field.kind === 'select'}>
          <select
            class={inputClass}
            disabled={disabled()}
            value={String(current() ?? '')}
            onChange={(e) => setField(field.name, e.currentTarget.value)}
          >
            <option value="">Select…</option>
            <For each={field.options ?? []}>
              {(o) => <option value={o}>{o}</option>}
            </For>
          </select>
        </Match>
        <Match when={field.kind === 'switch'}>
          <input
            type="checkbox"
            class="h-4 w-4 self-start"
            disabled={disabled()}
            checked={current() === true}
            onChange={(e) => setField(field.name, e.currentTarget.checked)}
          />
        </Match>
        <Match when={field.kind === 'number'}>
          <input
            type="number"
            class={inputClass}
            placeholder={field.placeholder}
            disabled={disabled()}
            value={String(current() ?? '')}
            onInput={(e) => {
              const raw = e.currentTarget.value;
              setField(field.name, raw === '' ? '' : Number(raw));
            }}
          />
        </Match>
        <Match when={field.kind === 'date'}>
          <input
            type="date"
            class={inputClass}
            disabled={disabled()}
            value={String(current() ?? '')}
            onInput={(e) => setField(field.name, e.currentTarget.value)}
          />
        </Match>
        <Match when={field.kind === 'text'}>
          <input
            type="text"
            class={inputClass}
            placeholder={field.placeholder}
            disabled={disabled()}
            value={String(current() ?? '')}
            onInput={(e) => setField(field.name, e.currentTarget.value)}
          />
        </Match>
      </Switch>
    );
  };

  return (
    <div class="mx-4 my-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-lg ring-1 ring-gray-900/5 overflow-hidden">
      <div class="flex items-start justify-between px-4 pt-3 pb-2">
        <p class="text-sm font-semibold text-text-primary">
          {props.spec.title ?? 'Aidy needs your input'}
        </p>
        <Show when={!disabled() && props.onDismiss}>
          <button
            type="button"
            onClick={() => props.onDismiss?.()}
            class="flex-shrink-0 p-1 rounded text-text-tertiary hover:text-text-primary hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            aria-label="Dismiss"
          >
            <X class="w-4 h-4" />
          </button>
        </Show>
      </div>
      <div class="px-4 pb-4">{renderNode(props.spec.root)}</div>
    </div>
  );
}

function Chart(props: { node: Extract<UiNode, { type: 'chart' }> }) {
  const max = () => Math.max(1, ...props.node.points.map((p) => p.value));
  return (
    <Show
      when={props.node.kind === 'bar'}
      fallback={
        <svg viewBox="0 0 100 40" class="w-full h-28 text-primary" role="img">
          <polyline
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            points={props.node.points
              .map(
                (p, i, all) =>
                  `${(i / Math.max(1, all.length - 1)) * 100},${40 - (p.value / max()) * 36}`,
              )
              .join(' ')}
          />
        </svg>
      }
    >
      <div class="flex h-28 items-end gap-1.5" role="img">
        <For each={props.node.points}>
          {(p) => (
            <div class="flex flex-1 flex-col items-center gap-1 min-w-0">
              <div
                class="w-full rounded-t bg-primary/80"
                style={{ height: `${Math.max(2, (p.value / max()) * 100)}%` }}
                title={`${p.label}: ${p.value}`}
              />
              <span class="w-full truncate text-center text-[10px] text-text-muted">
                {p.label}
              </span>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

const rowKey = (tableIndex: number, row: number) => tableIndex * 100000 + row;

function cellText(cell: UiCell | undefined): string {
  if (cell === null || cell === undefined) return '';
  return String(cell);
}

function collectFields(node: UiNode): UiField[] {
  if (node.type === 'form') return node.fields;
  if (node.type === 'stack') return node.children.flatMap(collectFields);
  return [];
}

function initialValues(root: UiNode): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  for (const f of collectFields(root)) {
    if (f.default !== undefined) out[f.name] = f.default;
    else if (f.kind === 'switch') out[f.name] = false;
  }
  return out;
}

function requiredMissing(root: UiNode, values: Record<string, Scalar>) {
  return collectFields(root)
    .filter((f) => f.required && (values[f.name] ?? '') === '')
    .map((f) => f.name);
}
