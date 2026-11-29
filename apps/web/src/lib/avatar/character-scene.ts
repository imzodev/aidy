/**
 * The built-in agent character, drawn with three.js from simple shapes: a
 * glossy body, a dark face screen with glowing eyes and mouth, two floating
 * hands, and an accessory. Only imported through `renderer.ts`, which is
 * itself loaded with `import()`, so three.js never lands in the main bundle.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import {
  AVATAR_MOODS,
  type AgentCharacter,
  type AgentCharacterShape,
  type AvatarMood,
  type AvatarPose,
  type AvatarTheme,
} from '@aidyagent/shared-types';

/** Where things go on each body shape, in scene units. */
const SHAPE_METRICS: Record<
  AgentCharacterShape,
  {
    halfWidth: number;
    top: number;
    bottom: number;
    faceY: number;
    faceW: number;
    faceH: number;
  }
> = {
  round: {
    halfWidth: 1,
    top: 0.94,
    bottom: -0.94,
    faceY: 0.1,
    faceW: 0.66,
    faceH: 0.44,
  },
  tall: {
    halfWidth: 0.78,
    top: 1.155,
    bottom: -1.155,
    faceY: 0.4,
    faceW: 0.56,
    faceH: 0.4,
  },
  square: {
    halfWidth: 0.95,
    top: 0.875,
    bottom: -0.875,
    faceY: 0.08,
    faceW: 0.7,
    faceH: 0.46,
  },
  drop: {
    halfWidth: 1,
    top: 1.3,
    bottom: -0.94,
    faceY: -0.02,
    faceW: 0.64,
    faceH: 0.42,
  },
};

const EYE_COLOR = '#EAF7FF';
const SCREEN_COLOR = '#0E1320';

export const REST_POSE: AvatarPose = {
  y: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  squash: 0,
  eyeX: 0,
  eyeY: 0,
  eyeOpen: 0,
  eyeTilt: 0,
  mouthOpen: 0,
  frown: 0,
  handLeftY: 0,
  handRightY: 0,
  thought: 0,
  ring: 0,
  glow: 0,
};

/** Body language for one mood at time `t` (seconds). */
export function poseFor(mood: AvatarMood, t: number): AvatarPose {
  const s = Math.sin;
  switch (mood) {
    case 'idle':
      return {
        ...REST_POSE,
        y: 0.05 * s(t * 1.6),
        squash: 0.012 * s(t * 1.6),
        rotY: 0.12 * s(t * 0.35),
        rotZ: 0.035 * s(t * 0.5),
        eyeX: 0.03 * s(t * 0.35),
        handLeftY: 0.04 * s(t * 1.6 + 0.6),
        handRightY: 0.04 * s(t * 1.6 + 1.2),
      };
    case 'thinking':
      return {
        ...REST_POSE,
        y: 0.03 * s(t * 1.2),
        rotX: -0.1,
        rotY: 0.22 + 0.04 * s(t * 0.8),
        rotZ: 0.1,
        eyeX: 0.05,
        eyeY: 0.05,
        handRightY: 0.3,
        handLeftY: 0.02 * s(t * 1.2),
        thought: 1,
        glow: 0.5,
      };
    case 'talking':
      return {
        ...REST_POSE,
        y: 0.035 * s(t * 3),
        squash: 0.025 * s(t * 9),
        rotY: 0.14 * s(t * 0.8),
        rotZ: 0.03 * s(t * 1.7),
        mouthOpen: 0.5 + 0.5 * s(t * 13),
        handLeftY: 0.08 * s(t * 4),
        handRightY: 0.08 * s(t * 4 + 2),
      };
    case 'working':
      return {
        ...REST_POSE,
        y: 0.035 * Math.abs(s(t * 6)),
        rotX: 0.08,
        rotZ: 0.04 * s(t * 6),
        eyeY: -0.03,
        eyeOpen: -0.15,
        handLeftY: 0.1 * s(t * 12),
        handRightY: -0.1 * s(t * 12),
        ring: 1,
        glow: 1,
      };
    case 'happy':
      return {
        ...REST_POSE,
        y: 0.22 * Math.abs(s(t * 4.5)),
        squash: -0.04 * Math.cos(t * 9),
        rotZ: 0.06 * s(t * 4.5),
        eyeOpen: -0.6,
        mouthOpen: 0.45,
        handLeftY: 0.38,
        handRightY: 0.38,
        glow: 0.8,
      };
    case 'sad':
      return {
        ...REST_POSE,
        y: -0.08 + 0.015 * s(t),
        rotX: 0.18,
        squash: -0.02,
        eyeY: -0.04,
        eyeOpen: -0.2,
        eyeTilt: 0.35,
        frown: 1,
        handLeftY: -0.12,
        handRightY: -0.12,
      };
  }
}

/**
 * Eases between moods: each mood has a weight that moves toward 1 (the
 * current mood) or 0, and the pose is the weighted mix.
 */
export class MoodMixer {
  private weights = new Map<AvatarMood, number>();
  private target: AvatarMood;

  constructor(mood: AvatarMood) {
    this.target = mood;
    for (const m of AVATAR_MOODS) this.weights.set(m, m === mood ? 1 : 0);
  }

  setTarget(mood: AvatarMood): void {
    this.target = mood;
  }

  /** Jump straight to the target (no easing). */
  settle(): void {
    for (const m of AVATAR_MOODS) {
      this.weights.set(m, m === this.target ? 1 : 0);
    }
  }

  step(dt: number): void {
    const k = 1 - Math.exp(-dt / 0.12);
    for (const m of AVATAR_MOODS) {
      const w = this.weights.get(m) ?? 0;
      const goal = m === this.target ? 1 : 0;
      this.weights.set(m, w + (goal - w) * k);
    }
  }

  pose(t: number): AvatarPose {
    const out: AvatarPose = { ...REST_POSE };
    let total = 0;
    for (const m of AVATAR_MOODS) total += this.weights.get(m) ?? 0;
    if (total <= 0) return out;
    const keys = Object.keys(out) as Array<keyof AvatarPose>;
    for (const m of AVATAR_MOODS) {
      const w = (this.weights.get(m) ?? 0) / total;
      if (w < 0.001) continue;
      const p = poseFor(m, t);
      for (const key of keys) out[key] += p[key] * w;
    }
    return out;
  }
}

function bodyGeometry(shape: AgentCharacterShape): THREE.BufferGeometry {
  switch (shape) {
    case 'round': {
      const g = new THREE.SphereGeometry(1, 64, 48);
      g.scale(1, 0.94, 0.92);
      return g;
    }
    case 'tall': {
      const g = new THREE.CapsuleGeometry(0.78, 0.75, 16, 48);
      g.scale(1, 1, 0.9);
      return g;
    }
    case 'square':
      return new RoundedBoxGeometry(1.9, 1.75, 1.5, 8, 0.48);
    case 'drop': {
      // A gumdrop: a sphere whose top half narrows and stretches upward.
      const g = new THREE.SphereGeometry(1, 64, 48);
      const pos = g.attributes.position;
      if (pos) {
        for (let i = 0; i < pos.count; i++) {
          const y = pos.getY(i);
          if (y > 0) {
            const k = 1 - 0.55 * y * y;
            pos.setXYZ(i, pos.getX(i) * k, y * 1.3, pos.getZ(i) * k);
          }
        }
      }
      g.scale(1, 1, 0.92);
      g.computeVertexNormals();
      return g;
    }
  }
}

/**
 * A copy of the body a hair larger, drawn only inside a rounded-rectangle
 * on its front: a face screen that hugs any body shape.
 */
function faceScreenMaterial(
  metrics: (typeof SHAPE_METRICS)[AgentCharacterShape],
): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: SCREEN_COLOR,
    roughness: 0.18,
    metalness: 0.1,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const face = new THREE.Vector4(
    0,
    metrics.faceY,
    metrics.faceW,
    metrics.faceH,
  );
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFace = { value: face };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFacePos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvFacePos = position;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vFacePos;\nuniform vec4 uFace;',
      )
      .replace(
        '#include <clipping_planes_fragment>',
        [
          '#include <clipping_planes_fragment>',
          'vec2 fp = (vFacePos.xy - uFace.xy) / uFace.zw;',
          'if (vFacePos.z < 0.0 || pow(abs(fp.x), 4.0) + pow(abs(fp.y), 4.0) > 1.0) discard;',
        ].join('\n'),
      );
  };
  return material;
}

function glowMaterial(
  color: THREE.ColorRepresentation,
): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color, toneMapped: false });
}

/** A lighter, warmer tint of the body color for glowing bits. */
function glowTint(bodyColor: string): THREE.Color {
  return new THREE.Color(bodyColor).lerp(new THREE.Color('#ffffff'), 0.45);
}

function shadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(0,0,0,0.55)');
    g.addColorStop(0.6, 'rgba(0,0,0,0.18)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  return new THREE.CanvasTexture(canvas);
}

/** The character as a three.js object, posed each frame by `update`. */
export class CharacterFigure {
  /** Add this to the scene. */
  readonly root = new THREE.Group();
  readonly metrics: (typeof SHAPE_METRICS)[AgentCharacterShape];

  private readonly figure = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly eyes: THREE.Object3D[] = [];
  private readonly eyeBase: THREE.Vector3[] = [];
  private readonly smile: THREE.Object3D;
  private readonly openMouth: THREE.Object3D;
  private readonly handLeft: THREE.Mesh;
  private readonly handRight: THREE.Mesh;
  private readonly thoughts: THREE.Mesh[] = [];
  private readonly ring = new THREE.Group();
  private readonly shadow: THREE.Mesh;
  private readonly glowing: THREE.MeshBasicMaterial[] = [];
  private readonly glowBase: THREE.Color[] = [];
  private readonly spinning: THREE.Object3D[] = [];
  private readonly baseY: number;
  private nextBlink = 2 + Math.random() * 3;

  constructor(character: AgentCharacter, theme: AvatarTheme) {
    const m = SHAPE_METRICS[character.shape];
    this.metrics = m;
    // Center the figure (body + accessory) vertically on the origin.
    this.baseY = -(m.top + m.bottom) / 2 + 0.05;

    const bodyMaterial = new THREE.MeshPhysicalMaterial({
      color: character.bodyColor,
      roughness: 0.42,
      metalness: 0,
      clearcoat: 0.8,
      clearcoatRoughness: 0.25,
    });

    const geometry = bodyGeometry(character.shape);
    const bodyMesh = new THREE.Mesh(geometry, bodyMaterial);
    this.body.add(bodyMesh);

    const screenGeometry = geometry.clone();
    screenGeometry.scale(1.012, 1.012, 1.012);
    const screen = new THREE.Mesh(screenGeometry, faceScreenMaterial(m));
    this.body.add(screen);

    // Find the screen's front surface so the eyes sit on it, whatever the
    // body's curvature.
    this.body.updateMatrixWorld(true);
    const raycaster = new THREE.Raycaster();
    const surfacePoint = (x: number, y: number) => {
      raycaster.set(new THREE.Vector3(x, y, 5), new THREE.Vector3(0, 0, -1));
      const hit = raycaster.intersectObject(screen, false)[0];
      return hit ? hit.point.z : 0.9;
    };

    const eyeMaterial = glowMaterial(EYE_COLOR);
    const eyeY = m.faceY + m.faceH * 0.14;
    const eyeDX = m.faceW * 0.42;
    const makeEye = (x: number): THREE.Object3D => {
      const group = new THREE.Group();
      let mesh: THREE.Mesh;
      switch (character.eyes) {
        case 'dots':
          mesh = new THREE.Mesh(
            new THREE.SphereGeometry(0.085, 24, 16),
            eyeMaterial,
          );
          mesh.scale.set(1, 1, 0.45);
          break;
        case 'ovals':
          mesh = new THREE.Mesh(
            new THREE.SphereGeometry(1, 24, 16),
            eyeMaterial,
          );
          mesh.scale.set(0.085, 0.14, 0.04);
          break;
        case 'happy':
          mesh = new THREE.Mesh(
            new THREE.TorusGeometry(0.085, 0.028, 10, 24, Math.PI),
            eyeMaterial,
          );
          break;
        case 'sleepy':
          mesh = new THREE.Mesh(
            new THREE.TorusGeometry(0.085, 0.026, 10, 24, Math.PI),
            eyeMaterial,
          );
          mesh.rotation.z = Math.PI;
          break;
        case 'visor':
          mesh = new THREE.Mesh(
            new THREE.SphereGeometry(1, 24, 16),
            eyeMaterial,
          );
          mesh.scale.set(0.13, 0.07, 0.035);
          break;
      }
      group.add(mesh);
      group.position.set(x, eyeY, surfacePoint(x, eyeY) + 0.01);
      return group;
    };
    if (character.eyes === 'visor') {
      // One wide visor bar reads better than two blobs.
      const bar = new THREE.Group();
      const mesh = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.06, eyeDX * 2, 8, 24),
        eyeMaterial,
      );
      mesh.rotation.z = Math.PI / 2;
      mesh.scale.set(1, 1, 0.5);
      bar.add(mesh);
      bar.position.set(0, eyeY, surfacePoint(0, eyeY) + 0.01);
      this.eyes.push(bar);
    } else {
      this.eyes.push(makeEye(-eyeDX), makeEye(eyeDX));
    }
    for (const eye of this.eyes) {
      this.eyeBase.push(eye.position.clone());
      this.body.add(eye);
    }

    const mouthY = m.faceY - m.faceH * 0.38;
    const mouthZ = surfacePoint(0, mouthY) + 0.01;
    this.smile = new THREE.Mesh(
      new THREE.TorusGeometry(0.07, 0.019, 8, 24, Math.PI),
      eyeMaterial,
    );
    this.smile.rotation.z = Math.PI;
    this.smile.position.set(0, mouthY + 0.03, mouthZ);
    this.body.add(this.smile);
    this.openMouth = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 12),
      eyeMaterial,
    );
    this.openMouth.position.set(0, mouthY, mouthZ);
    this.openMouth.scale.set(0.07, 0.0001, 0.02);
    this.body.add(this.openMouth);

    // Floating hands.
    const handGeometry = new THREE.SphereGeometry(0.19, 32, 24);
    this.handLeft = new THREE.Mesh(handGeometry, bodyMaterial);
    this.handRight = new THREE.Mesh(handGeometry, bodyMaterial);
    const handY = m.bottom * 0.32;
    this.handLeft.position.set(-(m.halfWidth + 0.14), handY, 0.2);
    this.handRight.position.set(m.halfWidth + 0.14, handY, 0.2);
    this.figure.add(this.handLeft, this.handRight);

    this.buildAccessory(character, m);

    // Thought bubbles (thinking).
    const bubbleMaterial = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(character.bodyColor).lerp(
        new THREE.Color('#ffffff'),
        0.7,
      ),
      roughness: 0.3,
      clearcoat: 1,
    });
    const bubbles: Array<[number, number, number]> = [
      [0.6, m.top + 0.04, 0.08],
      [0.84, m.top + 0.26, 0.115],
      [1.04, m.top + 0.55, 0.16],
    ];
    for (const [x, y, r] of bubbles) {
      const bubble = new THREE.Mesh(
        new THREE.SphereGeometry(r, 20, 14),
        bubbleMaterial,
      );
      bubble.position.set(x, y, 0.2);
      bubble.scale.setScalar(0.0001);
      this.thoughts.push(bubble);
      this.figure.add(bubble);
    }

    // Busy ring with beads (working).
    const ringMaterial = glowMaterial(glowTint(character.bodyColor));
    this.glowing.push(ringMaterial);
    this.glowBase.push(ringMaterial.color.clone());
    const ringRadius = m.halfWidth + 0.34;
    const torus = new THREE.Mesh(
      new THREE.TorusGeometry(ringRadius, 0.018, 8, 120),
      ringMaterial,
    );
    torus.rotation.x = Math.PI / 2;
    this.ring.add(torus);
    for (let i = 0; i < 3; i++) {
      const bead = new THREE.Mesh(
        new THREE.SphereGeometry(0.06, 16, 12),
        ringMaterial,
      );
      const a = (i / 3) * Math.PI * 2;
      bead.position.set(Math.cos(a) * ringRadius, 0, Math.sin(a) * ringRadius);
      this.ring.add(bead);
    }
    this.ring.rotation.z = 0.28;
    this.ring.position.y = (m.top + m.bottom) / 2 - 0.1;
    this.ring.scale.setScalar(0.0001);
    this.figure.add(this.ring);

    this.figure.add(this.body);
    this.figure.position.y = this.baseY;

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.6, 2.6),
      new THREE.MeshBasicMaterial({
        map: shadowTexture(),
        transparent: true,
        depthWrite: false,
        opacity: theme === 'dark' ? 0.8 : 0.5,
      }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = this.baseY + m.bottom - 0.32;
    this.root.add(this.figure, this.shadow);
  }

  private buildAccessory(
    character: AgentCharacter,
    m: (typeof SHAPE_METRICS)[AgentCharacterShape],
  ): void {
    const dark = new THREE.MeshPhysicalMaterial({
      color: '#2C2C2E',
      roughness: 0.4,
      clearcoat: 0.6,
    });
    switch (character.accessory) {
      case 'none':
        return;
      case 'antenna': {
        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(0.03, 0.035, 0.42, 12),
          dark,
        );
        stem.position.set(0, m.top + 0.17, 0);
        const ballMaterial = glowMaterial(glowTint(character.bodyColor));
        this.glowing.push(ballMaterial);
        this.glowBase.push(ballMaterial.color.clone());
        const ball = new THREE.Mesh(
          new THREE.SphereGeometry(0.1, 24, 16),
          ballMaterial,
        );
        ball.position.set(0, m.top + 0.42, 0);
        this.body.add(stem, ball);
        return;
      }
      case 'headphones': {
        const centerY = character.shape === 'tall' ? m.faceY : m.faceY + 0.02;
        const radius = Math.max(m.halfWidth + 0.06, m.top - centerY + 0.1);
        const band = new THREE.Mesh(
          new THREE.TorusGeometry(radius, 0.055, 12, 64, Math.PI),
          dark,
        );
        band.position.set(0, centerY, -0.05);
        band.scale.set((m.halfWidth + 0.08) / radius, 1, 1);
        const cupGeometry = new THREE.CylinderGeometry(0.24, 0.24, 0.18, 32);
        const cushion = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color(character.bodyColor).multiplyScalar(0.55),
          roughness: 0.6,
        });
        for (const side of [-1, 1]) {
          const cup = new THREE.Mesh(cupGeometry, dark);
          cup.rotation.z = Math.PI / 2;
          cup.position.set(side * (m.halfWidth + 0.06), centerY, -0.05);
          const pad = new THREE.Mesh(
            new THREE.CylinderGeometry(0.18, 0.18, 0.06, 32),
            cushion,
          );
          pad.rotation.z = Math.PI / 2;
          pad.position.set(side * (m.halfWidth + 0.17), centerY, -0.05);
          this.body.add(cup, pad);
        }
        this.body.add(band);
        return;
      }
      case 'leaf': {
        const green = new THREE.MeshPhysicalMaterial({
          color: '#248A3D',
          roughness: 0.45,
          clearcoat: 0.5,
        });
        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(0.025, 0.03, 0.26, 10),
          green,
        );
        stem.position.set(0, m.top + 0.1, 0);
        stem.rotation.z = -0.15;
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), green);
        leaf.scale.set(0.27, 0.05, 0.13);
        leaf.position.set(0.2, m.top + 0.25, 0);
        leaf.rotation.z = 0.55;
        this.spinning.push(leaf);
        this.body.add(stem, leaf);
        return;
      }
      case 'halo': {
        const haloMaterial = glowMaterial('#FFD60A');
        this.glowing.push(haloMaterial);
        this.glowBase.push(haloMaterial.color.clone());
        const halo = new THREE.Mesh(
          new THREE.TorusGeometry(0.44, 0.045, 12, 64),
          haloMaterial,
        );
        halo.rotation.x = Math.PI / 2 - 0.25;
        halo.position.set(0, m.top + 0.34, 0);
        this.spinning.push(halo);
        this.body.add(halo);
        return;
      }
      case 'cap': {
        // A graduation cap.
        const skull = new THREE.Mesh(
          new THREE.CylinderGeometry(0.42, 0.48, 0.24, 32),
          dark,
        );
        skull.position.set(0, m.top + 0.02, 0);
        const board = new THREE.Mesh(
          new RoundedBoxGeometry(1.1, 0.06, 1.1, 2, 0.02),
          dark,
        );
        board.position.set(0, m.top + 0.16, 0);
        board.rotation.y = Math.PI / 4;
        const gold = new THREE.MeshPhysicalMaterial({
          color: '#FFCC00',
          roughness: 0.35,
          metalness: 0.3,
        });
        const button = new THREE.Mesh(
          new THREE.SphereGeometry(0.05, 12, 8),
          gold,
        );
        button.position.set(0, m.top + 0.2, 0);
        const cord = new THREE.Mesh(
          new THREE.CylinderGeometry(0.014, 0.014, 0.5, 6),
          gold,
        );
        cord.position.set(0.5, m.top - 0.04, 0.1);
        const tassel = new THREE.Mesh(
          new THREE.ConeGeometry(0.06, 0.16, 12),
          gold,
        );
        tassel.position.set(0.5, m.top - 0.32, 0.1);
        this.body.add(skull, board, button, cord, tassel);
        return;
      }
    }
  }

  /** Moods are fully procedural here (see GlbFigure for clip-driven ones). */
  setMood(_mood: AvatarMood): void {}

  /** Apply a pose; `t` (seconds) drives blinking and spinning bits. */
  update(pose: AvatarPose, t: number): void {
    this.figure.position.y = this.baseY + pose.y;
    this.body.rotation.set(pose.rotX, pose.rotY, pose.rotZ);
    this.body.scale.set(
      1 - pose.squash * 0.5,
      1 + pose.squash,
      1 - pose.squash * 0.5,
    );

    let blink = 1;
    if (t > this.nextBlink) {
      const phase = (t - this.nextBlink) / 0.14;
      if (phase >= 1) this.nextBlink = t + 2.5 + Math.random() * 3;
      else blink = Math.abs(1 - 2 * phase);
    }
    const open = Math.max(0.08, (1 + pose.eyeOpen) * blink);
    this.eyes.forEach((eye, i) => {
      const base = this.eyeBase[i];
      if (!base) return;
      eye.position.set(base.x + pose.eyeX, base.y + pose.eyeY, base.z);
      eye.scale.set(1, open, 1);
      const side = base.x < 0 ? -1 : base.x > 0 ? 1 : 0;
      eye.rotation.z = -side * pose.eyeTilt;
    });

    const mouth = Math.max(0, Math.min(1, pose.mouthOpen));
    this.openMouth.scale.set(0.07, Math.max(0.0001, 0.075 * mouth), 0.02);
    this.smile.visible = mouth < 0.3;
    // Flip the smile into a frown.
    this.smile.scale.set(1, 1 - 2 * Math.max(0, Math.min(1, pose.frown)), 1);
    this.smile.position.y =
      this.metrics.faceY - this.metrics.faceH * 0.38 + 0.03 - 0.05 * pose.frown;

    const handY = this.metrics.bottom * 0.32;
    this.handLeft.position.y = handY + pose.handLeftY;
    this.handRight.position.y = handY + pose.handRightY;

    this.thoughts.forEach((bubble, i) => {
      const pop = 0.75 + 0.25 * Math.sin(t * 3 - i * 0.9);
      bubble.scale.setScalar(Math.max(0.0001, pose.thought * pop));
    });

    this.ring.scale.setScalar(Math.max(0.0001, pose.ring));
    this.ring.rotation.y = t * 2.4;

    for (const obj of this.spinning) obj.rotation.y = t * 0.8;

    const pulse = 0.5 + 0.5 * Math.sin(t * 6);
    this.glowing.forEach((material, i) => {
      const base = this.glowBase[i];
      if (!base) return;
      material.color.copy(base).multiplyScalar(1 + pose.glow * pulse * 0.8);
    });

    // The shadow shrinks as the figure lifts.
    const lift = Math.max(0, pose.y);
    this.shadow.scale.setScalar(1 - Math.min(0.4, lift * 1.2));
  }

  dispose(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const materials: THREE.Material[] = Array.isArray(obj.material)
          ? obj.material
          : [obj.material];
        for (const material of materials) {
          if (material instanceof THREE.MeshBasicMaterial)
            material.map?.dispose();
          material.dispose();
        }
      }
    });
  }
}
