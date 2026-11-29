/**
 * three.js side of the avatar: live canvases and still snapshots. Loaded only
 * through `import()` (see `load-renderer.ts`), so three.js stays in its own
 * chunk.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  AgentCharacter,
  AvatarMood,
  AvatarTheme,
  LiveAvatarHandle,
  LiveAvatarOptions,
} from '@aidyagent/shared-types';
import { CharacterFigure, MoodMixer, poseFor } from './character-scene';
import { GlbFigure } from './glb-figure';

const FOV = 30;
const LIVE_DISTANCE = 8;
const SNAPSHOT_DISTANCE = 6.1;
const SNAPSHOT_PX = 256;

function createStage(renderer: THREE.WebGLRenderer, theme: AvatarTheme) {
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environment = environment;
  scene.environmentIntensity = 0.35;

  scene.add(new THREE.HemisphereLight('#ffffff', '#b8c0cc', 0.7));
  const key = new THREE.DirectionalLight('#ffffff', 2.2);
  key.position.set(2.5, 4, 5);
  scene.add(key);
  // A cool rim so the silhouette separates from dark backgrounds.
  const rim = new THREE.DirectionalLight(
    theme === 'dark' ? '#9fc7ff' : '#ffffff',
    theme === 'dark' ? 2.4 : 1.2,
  );
  rim.position.set(-3, 2.5, -4);
  scene.add(rim);

  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 50);
  return { scene, camera, environment };
}

function configure(renderer: THREE.WebGLRenderer): void {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.setClearColor(0x000000, 0);
}

const reducedMotionQuery = () =>
  typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : undefined;

/** Mount an animated avatar on `canvas`. Throws when WebGL is unavailable. */
export function mountLiveAvatar(
  canvas: HTMLCanvasElement,
  options: LiveAvatarOptions,
): LiveAvatarHandle {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
  });
  configure(renderer);
  const narrow = window.matchMedia?.('(max-width: 767px)').matches ?? false;
  renderer.setPixelRatio(
    Math.min(window.devicePixelRatio || 1, narrow ? 1.5 : 2),
  );

  let theme = options.theme;
  let stage = createStage(renderer, theme);
  stage.camera.position.set(0, 0.35, LIVE_DISTANCE);
  stage.camera.lookAt(0, 0.3, 0);

  let character = options.character;
  let modelUrl = options.modelUrl;
  let mood = options.mood;
  let figure: CharacterFigure | GlbFigure = new CharacterFigure(
    character,
    theme,
  );
  stage.scene.add(figure.root);
  const mixer = new MoodMixer(options.mood);
  let disposed = false;
  // Bumped on every rebuild so a slow model load can't replace a newer one.
  let generation = 0;

  const resize = () => {
    const width = canvas.clientWidth || canvas.width;
    const height = canvas.clientHeight || canvas.height;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    stage.camera.aspect = width / height;
    stage.camera.updateProjectionMatrix();
  };
  resize();

  const motionQuery = reducedMotionQuery();
  let reduced = motionQuery?.matches ?? false;
  let visible = true;
  let frame = 0;
  let last = performance.now();
  let t = 0;

  const draw = () => {
    figure.update(mixer.pose(t), t);
    renderer.render(stage.scene, stage.camera);
  };

  const tick = (now: number) => {
    frame = 0;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    t += dt;
    mixer.step(dt);
    draw();
    schedule();
  };

  const schedule = () => {
    if (frame || reduced || !visible || document.hidden) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  };

  /** Reduced motion: one still frame of the mood, no loop. */
  const drawStill = () => {
    mixer.settle();
    figure.update(mixer.pose(0.6), 0);
    renderer.render(stage.scene, stage.camera);
  };

  const refresh = () => (reduced ? drawStill() : schedule());

  const observer =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((entries) => {
          visible = entries.some((e) => e.isIntersecting);
          refresh();
        })
      : undefined;
  observer?.observe(canvas);
  const resizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          resize();
          if (reduced) drawStill();
        })
      : undefined;
  resizeObserver?.observe(canvas);
  const onVisibility = () => refresh();
  document.addEventListener('visibilitychange', onVisibility);
  const onMotion = (e: MediaQueryListEvent) => {
    reduced = e.matches;
    refresh();
  };
  motionQuery?.addEventListener('change', onMotion);

  draw();
  refresh();

  const swap = (next: CharacterFigure | GlbFigure) => {
    stage.scene.remove(figure.root);
    figure.dispose();
    figure = next;
    figure.setMood(mood);
    stage.scene.add(figure.root);
    if (reduced) drawStill();
    else draw();
  };

  /** Load the custom model; the built-in character stays if it fails. */
  const loadModel = (url: string, gen: number) => {
    GlbFigure.load(url, theme).then(
      (glb) => {
        if (disposed || gen !== generation) glb.dispose();
        else swap(glb);
      },
      () => {},
    );
  };

  const rebuild = () => {
    generation++;
    swap(new CharacterFigure(character, theme));
    if (modelUrl) loadModel(modelUrl, generation);
  };
  if (modelUrl) loadModel(modelUrl, generation);

  return {
    setMood: (next: AvatarMood) => {
      mood = next;
      mixer.setTarget(next);
      figure.setMood(next);
      if (reduced) drawStill();
    },
    setCharacter: (next: AgentCharacter) => {
      character = next;
      rebuild();
    },
    setModelUrl: (next: string | undefined) => {
      if (next === modelUrl) return;
      modelUrl = next;
      rebuild();
    },
    setTheme: (next: AvatarTheme) => {
      if (next === theme) return;
      theme = next;
      stage.environment.dispose();
      const camera = stage.camera;
      stage = createStage(renderer, theme);
      stage.camera.copy(camera);
      rebuild();
    },
    dispose: () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      resizeObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      motionQuery?.removeEventListener('change', onMotion);
      figure.dispose();
      stage.environment.dispose();
      renderer.dispose();
    },
  };
}

let snapshotRenderer: THREE.WebGLRenderer | undefined;
const snapshotStages = new Map<AvatarTheme, ReturnType<typeof createStage>>();

/**
 * A still PNG (data URL) of the character (or the custom model at
 * `modelUrl`) in a three-quarter view. All
 * snapshots share one offscreen renderer, so lists of agents never use more
 * than one WebGL context.
 */
export async function renderSnapshot(
  character: AgentCharacter,
  theme: AvatarTheme,
  modelUrl?: string,
): Promise<string> {
  if (!snapshotRenderer) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SNAPSHOT_PX;
    snapshotRenderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
    });
    configure(snapshotRenderer);
    snapshotRenderer.setPixelRatio(1);
    snapshotRenderer.setSize(SNAPSHOT_PX, SNAPSHOT_PX, false);
  }
  const renderer = snapshotRenderer;
  let stage = snapshotStages.get(theme);
  if (!stage) {
    stage = createStage(renderer, theme);
    stage.camera.position.set(0, 0.2, SNAPSHOT_DISTANCE);
    stage.camera.lookAt(0, 0.1, 0);
    snapshotStages.set(theme, stage);
  }
  const figure = modelUrl
    ? await GlbFigure.load(modelUrl, theme)
    : new CharacterFigure(character, theme);
  figure.update({ ...poseFor('idle', 0), rotY: -0.32, rotZ: 0.03 }, 0);
  stage.scene.add(figure.root);
  renderer.render(stage.scene, stage.camera);
  const url = renderer.domElement.toDataURL('image/png');
  stage.scene.remove(figure.root);
  figure.dispose();
  return url;
}
