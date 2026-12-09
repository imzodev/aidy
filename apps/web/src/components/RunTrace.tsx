import { For, Show, createResource } from 'solid-js';
import { Loader } from 'lucide-solid';
import { getRunTrace } from '../lib/api';
import { formatDuration, layoutSpans } from '../lib/run-trace-layout';

type RunTraceProps = { runId: string };

/** Timeline of one run: each model and tool call as a bar on a shared axis. */
export function RunTrace(props: RunTraceProps) {
  const [trace] = createResource(() => props.runId, getRunTrace);

  return (
    <div class="mt-2 text-xs" onClick={(e) => e.stopPropagation()}>
      <Show when={trace.loading}>
        <div class="text-text-tertiary">
          <Loader class="w-3 h-3 animate-spin inline mr-1" />
          Loading trace…
        </div>
      </Show>
      <Show when={trace.error}>
        <div class="text-red-600 dark:text-red-400">
          Couldn't load the trace.
        </div>
      </Show>
      <Show when={trace()}>
        {(t) => (
          <Show
            when={t().spans.length > 0}
            fallback={
              <div class="text-text-tertiary">
                No steps recorded for this run.
              </div>
            }
          >
            <div class="mb-1.5 text-text-tertiary tabular-nums">
              {t().totals.llmCalls} model call
              {t().totals.llmCalls === 1 ? '' : 's'} (
              {formatDuration(t().totals.llmMs)}) · {t().totals.toolCalls} tool
              call{t().totals.toolCalls === 1 ? '' : 's'} (
              {formatDuration(t().totals.toolMs)}) ·{' '}
              {(
                t().totals.promptTokens + t().totals.completionTokens
              ).toLocaleString('en-US')}{' '}
              tokens
              <Show when={t().totals.failures > 0}>
                {' · '}
                <span class="text-red-600 dark:text-red-400">
                  {t().totals.failures} failed
                </span>
              </Show>
            </div>
            <div class="space-y-1">
              <For each={layoutSpans(t().spans)}>
                {(bar) => (
                  <div class="flex items-center gap-2">
                    <div
                      class="w-28 sm:w-40 shrink-0 truncate"
                      title={
                        bar.span.kind === 'llm' && bar.span.providerId
                          ? `${bar.span.providerId}/${bar.span.name}`
                          : bar.span.name
                      }
                    >
                      <span class="text-text-tertiary">
                        {bar.span.kind === 'llm' ? 'model' : 'tool'}{' '}
                      </span>
                      {bar.span.name}
                    </div>
                    <div class="relative flex-1 h-2 rounded bg-gray-100 dark:bg-gray-700">
                      <div
                        class={`absolute top-0 h-2 rounded ${
                          bar.span.status === 'error'
                            ? 'bg-red-500'
                            : bar.span.kind === 'llm'
                              ? 'bg-blue-500'
                              : 'bg-emerald-500'
                        }`}
                        style={{
                          left: `${bar.leftPct}%`,
                          width: `${bar.widthPct}%`,
                        }}
                        title={bar.span.error}
                      />
                    </div>
                    <div class="w-14 shrink-0 text-right tabular-nums text-text-tertiary">
                      {formatDuration(bar.span.durationMs)}
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        )}
      </Show>
    </div>
  );
}
