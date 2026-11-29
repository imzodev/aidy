import { For, Show, createEffect, createSignal, on } from 'solid-js';
import {
  AGENT_CHARACTER_ACCESSORIES,
  AGENT_CHARACTER_COLORS,
  AGENT_CHARACTER_EYES,
  AGENT_CHARACTER_PRESETS,
  AGENT_CHARACTER_SHAPES,
  AVATAR_MOODS,
  isAgentIdentityHexColor,
  resolveAgentCharacter,
  type AgentCharacter,
  type AppearanceEditorProps,
  type AvatarMood,
} from '@aidyagent/shared-types';
import { AgentAvatar } from './AgentAvatar';

const MOOD_LABELS: Record<AvatarMood, string> = {
  idle: 'Idle',
  thinking: 'Thinking',
  talking: 'Talking',
  working: 'Working',
  happy: 'Happy',
  sad: 'Sad',
};

const titleCase = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);

const sameCharacter = (a: AgentCharacter, b: AgentCharacter) =>
  a.shape === b.shape &&
  a.bodyColor.toLowerCase() === b.bodyColor.toLowerCase() &&
  a.eyes === b.eyes &&
  a.accessory === b.accessory;

/**
 * Pick the agent's look: presets, then shape, eyes, accessory and color,
 * with a live preview that cycles through moods when clicked.
 */
export function AppearanceEditor(props: AppearanceEditorProps) {
  const saved = () => resolveAgentCharacter(props.agent);
  const [draft, setDraft] = createSignal<AgentCharacter>(saved());
  const [emoji, setEmoji] = createSignal(props.agent.identity?.emoji ?? '🤖');
  const [mood, setMood] = createSignal<AvatarMood>('idle');
  const hasModel = () => props.agent.identity?.avatar?.kind === 'model3d';

  // Switching agents resets the draft.
  createEffect(
    on(
      () => props.agent.id,
      () => {
        setDraft(saved());
        setEmoji(props.agent.identity?.emoji ?? '🤖');
      },
      { defer: true },
    ),
  );

  const dirty = () =>
    !sameCharacter(draft(), saved()) ||
    !props.agent.identity?.character ||
    emoji() !== (props.agent.identity?.emoji ?? '🤖');

  const patch = (change: Partial<AgentCharacter>) =>
    setDraft((prev) => ({ ...prev, ...change }));

  const cycleMood = () => {
    const i = AVATAR_MOODS.indexOf(mood());
    setMood(AVATAR_MOODS[(i + 1) % AVATAR_MOODS.length] ?? 'idle');
  };

  const save = () => {
    const character = draft();
    props.onSave({
      ...props.agent.identity,
      emoji: emoji().trim() || '🤖',
      accentColor: props.agent.identity?.accentColor ?? character.bodyColor,
      character,
    });
  };

  const chip = (active: boolean) =>
    `px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
      active
        ? 'bg-primary text-white'
        : 'bg-fill text-text-secondary hover:bg-fill-strong'
    }`;

  const Group = (p: {
    label: string;
    values: readonly string[];
    value: string;
    onPick: (value: string) => void;
  }) => (
    <div>
      <div class="text-xs font-medium text-text-tertiary mb-1.5">{p.label}</div>
      <div class="flex flex-wrap gap-1.5">
        <For each={p.values}>
          {(value) => (
            <button
              type="button"
              class={chip(p.value === value)}
              aria-pressed={p.value === value}
              onClick={() => p.onPick(value)}
            >
              {titleCase(value)}
            </button>
          )}
        </For>
      </div>
    </div>
  );

  return (
    <div class="flex flex-col md:flex-row gap-5 md:items-start">
      <div class="flex flex-col items-center gap-1 md:w-48 flex-shrink-0">
        <AgentAvatar
          agent={props.agent}
          character={draft()}
          mood={mood()}
          size={168}
          live
          onClick={cycleMood}
        />
        <button
          type="button"
          class="text-xs text-text-tertiary hover:text-text-secondary"
          onClick={cycleMood}
        >
          {MOOD_LABELS[mood()]} · tap to change
        </button>
      </div>

      <div class="flex-1 min-w-0 space-y-4">
        <div>
          <div class="text-xs font-medium text-text-tertiary mb-1.5">Looks</div>
          <div class="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
            <For each={AGENT_CHARACTER_PRESETS}>
              {(preset) => (
                <button
                  type="button"
                  class={`flex flex-col items-center gap-1 p-1.5 rounded-xl flex-shrink-0 transition-colors ${
                    sameCharacter(preset.character, draft())
                      ? 'bg-primary/10 ring-2 ring-primary'
                      : 'hover:bg-fill'
                  }`}
                  onClick={() => setDraft({ ...preset.character })}
                >
                  <AgentAvatar
                    agent={props.agent}
                    character={preset.character}
                    size={52}
                  />
                  <span class="text-[11px] text-text-secondary">
                    {preset.name}
                  </span>
                </button>
              )}
            </For>
          </div>
        </div>

        <Group
          label="Shape"
          values={AGENT_CHARACTER_SHAPES}
          value={draft().shape}
          onPick={(v) => patch({ shape: v as AgentCharacter['shape'] })}
        />
        <Group
          label="Eyes"
          values={AGENT_CHARACTER_EYES}
          value={draft().eyes}
          onPick={(v) => patch({ eyes: v as AgentCharacter['eyes'] })}
        />
        <Group
          label="Accessory"
          values={AGENT_CHARACTER_ACCESSORIES}
          value={draft().accessory}
          onPick={(v) => patch({ accessory: v as AgentCharacter['accessory'] })}
        />

        <div>
          <div class="text-xs font-medium text-text-tertiary mb-1.5">Color</div>
          <div class="flex flex-wrap items-center gap-2">
            <For each={AGENT_CHARACTER_COLORS}>
              {(color) => (
                <button
                  type="button"
                  title={color.label}
                  aria-label={color.label}
                  aria-pressed={
                    draft().bodyColor.toLowerCase() ===
                    color.value.toLowerCase()
                  }
                  class={`w-7 h-7 rounded-full transition-transform hover:scale-110 ${
                    draft().bodyColor.toLowerCase() ===
                    color.value.toLowerCase()
                      ? 'ring-2 ring-offset-2 ring-primary ring-offset-surface'
                      : ''
                  }`}
                  style={{ background: color.value }}
                  onClick={() => patch({ bodyColor: color.value })}
                />
              )}
            </For>
            <label
              class="w-7 h-7 rounded-full overflow-hidden border border-separator cursor-pointer"
              title="Custom color"
            >
              <input
                type="color"
                class="w-10 h-10 -m-1.5 cursor-pointer"
                value={draft().bodyColor}
                onInput={(e) => {
                  const value = e.currentTarget.value;
                  if (isAgentIdentityHexColor(value)) {
                    patch({ bodyColor: value });
                  }
                }}
              />
            </label>
          </div>
        </div>

        <div class="flex flex-wrap items-end gap-3">
          <label class="text-xs font-medium text-text-tertiary">
            <span class="block mb-1.5">Emoji (fallback)</span>
            <input
              type="text"
              maxLength={8}
              value={emoji()}
              onInput={(e) => setEmoji(e.currentTarget.value)}
              class="w-20 px-2 py-1.5 rounded-lg bg-fill text-base text-center text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </label>
          <div class="flex items-center gap-2 ml-auto">
            <button
              type="button"
              class="px-3 py-1.5 rounded-full text-xs font-medium text-text-secondary hover:bg-fill disabled:opacity-40"
              disabled={!dirty() || props.saving}
              onClick={() => {
                setDraft(saved());
                setEmoji(props.agent.identity?.emoji ?? '🤖');
              }}
            >
              Reset
            </button>
            <button
              type="button"
              class="px-4 py-1.5 rounded-full text-xs font-medium text-white bg-primary hover:bg-primary/90 disabled:opacity-40"
              disabled={!dirty() || props.saving}
              onClick={save}
            >
              {props.saving ? 'Saving…' : 'Save look'}
            </button>
          </div>
        </div>
        {props.error && (
          <p class="text-xs text-red-600 dark:text-red-400">{props.error}</p>
        )}

        <Show when={props.onUploadModel}>
          <div class="pt-3 border-t border-separator">
            <div class="text-xs font-medium text-text-tertiary mb-1.5">
              Custom 3D model
            </div>
            <div class="flex flex-wrap items-center gap-3">
              <Show
                when={hasModel()}
                fallback={
                  <span class="text-xs text-text-tertiary">
                    Upload a .glb (up to 10 MB) to use your own character. Clips
                    named idle, think, talk, work, happy or sad play with the
                    matching mood.
                  </span>
                }
              >
                <AgentAvatar agent={props.agent} size={52} />
                <span class="text-xs text-text-secondary">
                  Your model is shown instead of the character above.
                </span>
              </Show>
              <div class="flex items-center gap-2 ml-auto">
                <Show when={hasModel()}>
                  <button
                    type="button"
                    class="px-3 py-1.5 rounded-full text-xs font-medium text-red-600 dark:text-red-400 hover:bg-fill disabled:opacity-40"
                    disabled={props.modelBusy}
                    onClick={() => props.onRemoveModel?.()}
                  >
                    Remove
                  </button>
                </Show>
                <label
                  class={`px-3 py-1.5 rounded-full text-xs font-medium bg-fill text-text-secondary hover:bg-fill-strong cursor-pointer ${
                    props.modelBusy ? 'opacity-40 pointer-events-none' : ''
                  }`}
                >
                  {props.modelBusy
                    ? 'Uploading…'
                    : hasModel()
                      ? 'Replace .glb'
                      : 'Upload .glb'}
                  <input
                    type="file"
                    accept=".glb,model/gltf-binary"
                    class="hidden"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0];
                      e.currentTarget.value = '';
                      if (file) props.onUploadModel?.(file);
                    }}
                  />
                </label>
              </div>
            </div>
          </div>
        </Show>
      </div>
    </div>
  );
}
