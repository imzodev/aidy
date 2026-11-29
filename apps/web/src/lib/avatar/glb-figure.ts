/**
 * A user's own .glb as the avatar. It's centered and scaled to the same
 * size as the built-in character. Moods play the model's own animation
 * clips when their names match (idle, think, talk, work, happy, sad);
 * otherwise they become simple body language (bob, tilt, hop).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type {
  AvatarMood,
  AvatarPose,
  AvatarTheme,
} from '@aidyagent/shared-types';

const TARGET_HEIGHT = 2.3;

/** Clip-name patterns per mood, first match wins. */
const CLIP_PATTERNS: Record<AvatarMood, RegExp> = {
  idle: /idle|breath|stand/i,
  thinking: /think|ponder|wait/i,
  talking: /talk|speak|chat/i,
  working: /work|type|run|busy/i,
  happy: /happy|cheer|celebrat|jump|wave|yes/i,
  sad: /sad|cry|no\b|fail/i,
};

export class GlbFigure {
  readonly root = new THREE.Group();
  private readonly pivot = new THREE.Group();
  private readonly mixer: THREE.AnimationMixer | undefined;
  private readonly actions = new Map<AvatarMood, THREE.AnimationAction>();
  private current: THREE.AnimationAction | undefined;
  private readonly baseY: number;
  private readonly baseScale: number;
  private lastT = 0;

  private constructor(scene: THREE.Group, clips: THREE.AnimationClip[]) {
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const longest = Math.max(size.x, size.y, size.z) || 1;
    this.baseScale = TARGET_HEIGHT / longest;
    // Center horizontally and vertically on the origin.
    scene.position.set(-center.x, -center.y, -center.z);
    this.pivot.add(scene);
    this.pivot.scale.setScalar(this.baseScale);
    this.baseY = 0.1;
    this.pivot.position.y = this.baseY;
    this.root.add(this.pivot);

    if (clips.length > 0) {
      this.mixer = new THREE.AnimationMixer(scene);
      for (const mood of Object.keys(CLIP_PATTERNS) as AvatarMood[]) {
        const clip = clips.find((c) => CLIP_PATTERNS[mood].test(c.name));
        if (clip) this.actions.set(mood, this.mixer.clipAction(clip));
      }
      // A model with one unnamed clip: use it as the idle loop.
      const first = clips[0];
      if (!this.actions.has('idle') && first) {
        this.actions.set('idle', this.mixer.clipAction(first));
      }
    }
    this.setMood('idle');
  }

  /** Parse a .glb from a (blob) URL. */
  static async load(url: string, _theme: AvatarTheme): Promise<GlbFigure> {
    const gltf = await new GLTFLoader().loadAsync(url);
    return new GlbFigure(gltf.scene, gltf.animations);
  }

  /** Cross-fade to the mood's clip, when the model has one. */
  setMood(mood: AvatarMood): void {
    const next = this.actions.get(mood) ?? this.actions.get('idle');
    if (!next || next === this.current) return;
    next.reset().fadeIn(0.25).play();
    this.current?.fadeOut(0.25);
    this.current = next;
  }

  update(pose: AvatarPose, t: number): void {
    const dt = Math.max(0, Math.min(0.1, t - this.lastT));
    this.lastT = t;
    this.mixer?.update(dt);
    // Procedural body language on top of (or instead of) the clips.
    this.pivot.position.y = this.baseY + pose.y;
    this.pivot.rotation.set(pose.rotX * 0.6, pose.rotY, pose.rotZ);
    const s = this.baseScale;
    this.pivot.scale.set(
      s * (1 - pose.squash * 0.5),
      s * (1 + pose.squash),
      s * (1 - pose.squash * 0.5),
    );
  }

  dispose(): void {
    this.mixer?.stopAllAction();
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const materials: THREE.Material[] = Array.isArray(obj.material)
          ? obj.material
          : [obj.material];
        for (const material of materials) {
          for (const value of Object.values(material)) {
            if (value instanceof THREE.Texture) value.dispose();
          }
          material.dispose();
        }
      }
    });
  }
}
