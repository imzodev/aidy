import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
} from 'solid-js';
import { Bot } from 'lucide-solid';
import {
  resolveAgentCharacter,
  type AgentAvatarProps,
  type LiveAvatarHandle,
} from '@aidyagent/shared-types';
import { useOptionalTheme } from '../../lib/theme';
import {
  getSnapshot,
  loadRenderer,
  resolveModelUrl,
  supportsWebGL,
} from '../../lib/avatar/load-renderer';

/**
 * The agent's 3D character. `live` animates it in its own canvas (use it in
 * one or two places at most); otherwise it's a cached still image. Falls
 * back to the agent's emoji (or a bot icon) when WebGL isn't available or
 * while the 3D chunk loads.
 */
export function AgentAvatar(props: AgentAvatarProps) {
  const themeContext = useOptionalTheme();
  const theme = () => themeContext?.resolvedTheme() ?? 'light';
  const character = createMemo(
    () =>
      props.character ??
      resolveAgentCharacter(props.agent ?? { id: 'aidy', name: 'Aidy' }),
    undefined,
    {
      equals: (a, b) =>
        a.shape === b.shape &&
        a.bodyColor === b.bodyColor &&
        a.eyes === b.eyes &&
        a.accessory === b.accessory,
    },
  );
  // A custom .glb replaces the character, except in the editor preview
  // (which passes `character` to show the look being edited).
  const model = () => {
    const avatar = props.agent?.identity?.avatar;
    return !props.character && avatar?.kind === 'model3d'
      ? avatar.url
      : undefined;
  };
  const [failed, setFailed] = createSignal(!supportsWebGL());
  const [snapshot, setSnapshot] = createSignal<string | undefined>();
  const [liveReady, setLiveReady] = createSignal(false);

  const label = () =>
    props.agent ? `${props.agent.name} avatar` : 'Agent avatar';

  const Fallback = () => (
    <span
      class="flex items-center justify-center w-full h-full rounded-full"
      style={{
        background: props.agent?.identity?.accentColor
          ? `${props.agent.identity.accentColor}22`
          : 'var(--color-fill, rgba(120,120,128,0.12))',
        'font-size': `${Math.round(props.size * 0.55)}px`,
      }}
      aria-hidden="true"
    >
      <Show
        when={props.agent?.identity?.emoji}
        fallback={<Bot class="w-[60%] h-[60%] text-text-secondary" />}
      >
        <span class="leading-none">{props.agent?.identity?.emoji}</span>
      </Show>
    </span>
  );

  if (!props.live) {
    createEffect(
      on([character, theme, model, failed], ([c, t, m, isFailed]) => {
        if (isFailed) return;
        let current = true;
        onCleanup(() => (current = false));
        getSnapshot(c, t, m).then(
          (url) => current && setSnapshot(url),
          // A broken custom model falls back to the built-in character.
          () =>
            m
              ? getSnapshot(c, t).then(
                  (url) => current && setSnapshot(url),
                  () => current && setFailed(true),
                )
              : current && setFailed(true),
        );
      }),
    );
  }

  let canvas: HTMLCanvasElement | undefined;
  let handle: LiveAvatarHandle | undefined;

  onMount(() => {
    if (!props.live || failed() || !canvas) return;
    let disposed = false;
    onCleanup(() => {
      disposed = true;
      handle?.dispose();
      handle = undefined;
    });
    loadRenderer().then(
      async (mod) => {
        const stored = model();
        const modelUrl = stored
          ? await resolveModelUrl(stored).catch(() => undefined)
          : undefined;
        if (disposed || !canvas) return;
        try {
          handle = mod.mountLiveAvatar(canvas, {
            character: character(),
            mood: props.mood ?? 'idle',
            theme: theme(),
            modelUrl,
          });
          setLiveReady(true);
        } catch {
          setFailed(true);
        }
      },
      () => setFailed(true),
    );
  });

  createEffect(
    on(
      model,
      (stored) => {
        if (!liveReady()) return;
        if (!stored) {
          handle?.setModelUrl(undefined);
          return;
        }
        resolveModelUrl(stored).then(
          (url) => handle?.setModelUrl(url),
          () => handle?.setModelUrl(undefined),
        );
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      () => props.mood ?? 'idle',
      (mood) => liveReady() && handle?.setMood(mood),
    ),
  );
  createEffect(
    on(character, (c) => liveReady() && handle?.setCharacter(c), {
      defer: true,
    }),
  );
  createEffect(
    on(theme, (t) => liveReady() && handle?.setTheme(t), { defer: true }),
  );

  return (
    <span
      class={`relative inline-flex flex-shrink-0 ${props.onClick ? 'cursor-pointer' : ''} ${props.class ?? ''}`}
      style={{ width: `${props.size}px`, height: `${props.size}px` }}
      role="img"
      aria-label={label()}
      onClick={() => props.onClick?.()}
    >
      <Show when={!failed()} fallback={<Fallback />}>
        <Show
          when={props.live}
          fallback={
            <Show when={snapshot()} fallback={<Fallback />}>
              {(url) => (
                <img
                  src={url()}
                  alt=""
                  width={props.size}
                  height={props.size}
                  class="w-full h-full object-contain select-none"
                  draggable={false}
                />
              )}
            </Show>
          }
        >
          <Show when={!liveReady()}>
            <span class="absolute inset-0">
              <Fallback />
            </span>
          </Show>
          <canvas
            ref={canvas}
            class="w-full h-full block"
            style={{ opacity: liveReady() ? 1 : 0 }}
          />
        </Show>
      </Show>
    </span>
  );
}
