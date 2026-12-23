// Draws a loaded 3D model (issue #545): lights, a ground grid, the camera framed on it, and orbit, zoom and pan. In the
// page's lazy 3D part. It draws only when something moved, so an open model costs nothing while it is looked at.
import {
  BackSide, CanvasTexture, Color, CylinderGeometry, DecrementWrapStencilOp, DirectionalLight, DoubleSide, FrontSide, GridHelper, Group, HemisphereLight, IncrementWrapStencilOp, Material, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, NotEqualStencilFunc, PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator, Scene, SphereGeometry, Sprite, SpriteMaterial, SRGBColorSpace, Texture, Vector3,
  WebGLRenderer, type Object3D,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ModelProblem } from './model3d.ts';
import { cutAt, FROM, type Axis } from './model3dCut.ts';
import { gridStep, type LoadedModel } from './model3dFile.ts';
import { pickCorner, pickPoint, placeModel, type End, type Picked } from './model3dPick.ts';

export interface ModelScene {
  /** Back to how it opened. */
  reset(): void;
  /** The grid's square, in the file's unit. */
  grid: number;
  /** From now on a click or a tap on the model calls `picked` with the point there; a drag still turns it. Null: no more. */
  onPick(picked: ((at: Picked) => void) | null): void;
  /** Shows a numbered marker at a picked point (issue #800); the function takes it away. */
  mark(at: Picked, n: number): () => void;
  /** As onPick, for a measurement (issue #801): a click near a corner gives the corner. One of the two is on at a time. */
  onEnd(picked: ((at: End) => void) | null): void;
  /** Shows a measurement's first end, or both and the line between them; the function takes it away. */
  measure(ends: End[]): () => void;
  /** Cuts the model open across one of the file's axes, `depth` 0 to 1; gives where, on that axis. Null: whole again. */
  cut(axis: Axis, depth: number): number;
  uncut(): void;
  dispose(): void;
}

/** Frees what a model holds on the graphics card. */
function free(root: Object3D): void {
  root.traverse((o) => {
    const { geometry, material } = o as Mesh;
    geometry?.dispose();
    for (const m of ([] as Material[]).concat(material ?? [])) {
      for (const v of Object.values(m)) {
        if (!(v instanceof Texture)) continue;
        (v.image as ImageBitmap | undefined)?.close?.();
        v.dispose();
      }
      m.dispose();
    }
  });
}

/** A click or a tap may slip this far, in pixels, before it is a drag. */
const SLIP = { mouse: 4, touch: 10 };
const MARK = '#d6246e';
/** How near a corner, in pixels, a click takes it. */
const REACH = { mouse: 10, touch: 22 };
/** The filled face of a cut: its own colour, so it isn't taken for a side of the part. */
const CUT = '#e2b25c';
/** A measurement: white in a dark edge, to be seen on any part. */
const LINE = { ink: '#ffffff', edge: '#10151c' };
/** The layer of what counts as solid, for filling the cut. */
const SOLID = 1;

/**
 * A marker, in pixels (each is scaled as it is drawn, so it looks as big from near as from far): a dot on the spot, and
 * its number on a disc that stands off the surface, so the surface never cuts it. Seen through the model when behind it.
 */
function marker(at: Picked, n: number): Group {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ink = canvas.getContext('2d')!;
  ink.arc(32, 32, 28, 0, 2 * Math.PI);
  ink.fillStyle = MARK;
  ink.fill();
  ink.lineWidth = 5;
  ink.strokeStyle = ink.fillStyle = '#ffffff';
  ink.stroke();
  ink.font = `bold ${n > 9 ? 28 : 36}px system-ui, sans-serif`;
  ink.textAlign = 'center';
  ink.textBaseline = 'middle';
  ink.fillText(String(n), 32, 34);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  const solid = new MeshBasicMaterial({ color: MARK });
  const stem = new Mesh(new CylinderGeometry(1, 1, 9), solid);
  stem.position.y = 4.5;
  const disc = new Sprite(new SpriteMaterial({ map }));
  const through = new Sprite(new SpriteMaterial({ map, depthTest: false, opacity: 0.35 }));
  for (const s of [disc, through]) {
    s.position.y = 18;
    s.scale.setScalar(22);
  }
  const group = new Group().add(new Mesh(new SphereGeometry(4, 16, 12), solid), stem, through, disc);
  group.position.copy(at.point);
  group.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), at.normal);
  return group;
}

/** A measurement's end, in pixels as a marker is; seen through the model. */
function endDot({ point }: End): Group {
  const ball = (r: number, color: string, renderOrder: number) => {
    const m = new Mesh(new SphereGeometry(r, 16, 12), new MeshBasicMaterial({ color, depthTest: false, transparent: true }));
    m.renderOrder = renderOrder;
    return m;
  };
  const group = new Group().add(ball(6, LINE.edge, 12), ball(4, LINE.ink, 13));
  group.position.copy(point);
  return group;
}

/** The line between two ends; seen through the model. */
function endLine(from: End, to: End): Line2[] {
  return ([[6, LINE.edge, 10], [2.5, LINE.ink, 11]] as const).map(([linewidth, color, renderOrder]) => {
    const line = new Line2(new LineGeometry().setPositions([...from.point.toArray(), ...to.point.toArray()]), new LineMaterial({ color, linewidth, depthTest: false, transparent: true }));
    line.renderOrder = renderOrder;
    return line;
  });
}

/** Shows `model` in `stage`, filling it; the background is the stage's own, so it follows the theme. */
export function showModel(stage: HTMLElement, label: string, model: LoadedModel): ModelScene {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true, stencil: true });
  } catch {
    free(model.object);
    throw new ModelProblem("This browser can't draw 3D here: WebGL is switched off or not available.");
  }
  const canvas = renderer.domElement;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  const scene = new Scene();
  // Something to reflect: without it a glTF's metal is black.
  const surround = () => {
    const room = new RoomEnvironment();
    const pmrem = new PMREMGenerator(renderer);
    const made = pmrem.fromScene(room, 0.04);
    scene.environment = made.texture;
    pmrem.dispose();
    room.dispose();
    return made;
  };
  let surroundings = surround();
  scene.environmentIntensity = 0.45;

  const placed = placeModel(model);
  const { size } = placed;
  scene.add(placed.root);
  // A single point has no size; anything above 0 frames it.
  const radius = Math.max(size.length() / 2, 1e-6);

  const across = Math.max(size.x, size.z, radius / 2);
  const step = gridStep(across);
  const squares = Math.ceil((across * 1.8) / step / 2) * 2;
  const grid = new GridHelper(step * squares, squares, new Color('#7f93ad'), new Color('#66717f'));
  grid.material.transparent = true;
  grid.material.opacity = 0.45;
  grid.material.depthWrite = false;
  // Just under the model, so a flat underside doesn't flicker through it.
  grid.position.y = -radius * 0.002;
  scene.add(grid);

  const camera = new PerspectiveCamera(40, 1, radius / 100, radius * 100);
  // The lights go with the camera, so the side looked at is always lit.
  const key = new DirectionalLight('#ffffff', 1.35);
  key.position.set(-0.6, 0.9, 1);
  const fill = new DirectionalLight('#c8d8ff', 0.5);
  fill.position.set(1, -0.2, 0.6);
  camera.add(key, fill);
  scene.add(camera, new HemisphereLight('#eef3ff', '#3a3f4a', 0.6));

  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = radius / 20;
  controls.maxDistance = radius * 30;

  // The cut. The card counts, at each pixel, the surfaces behind the plane: one more for each left, one less for each
  // entered. Where that is not 0 the plane goes through the solid, and the cut face is drawn there.
  renderer.localClippingEnabled = true;
  const plane = new Plane();
  let isCut = false;
  const materials = new Set<Material>();
  placed.root.traverse((o) => {
    // Loose lines and points are cut away too, but are nothing solid.
    if (o instanceof Mesh) o.layers.enable(SOLID);
    for (const m of ([] as Material[]).concat((o as Mesh).material ?? [])) materials.add(m);
  });
  const counts = ([[BackSide, IncrementWrapStencilOp], [FrontSide, DecrementWrapStencilOp]] as const).map(([side, stencilZPass]) =>
    new MeshBasicMaterial({ side, stencilZPass, stencilWrite: true, colorWrite: false, depthWrite: false, depthTest: false, clippingPlanes: [plane] }));
  const face = new Mesh(new PlaneGeometry(radius * 4, radius * 4), new MeshStandardMaterial({
    color: CUT, roughness: 0.8, metalness: 0, side: DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: NotEqualStencilFunc,
  }));
  face.visible = false;
  scene.add(face);

  /** What keeps its size in pixels. */
  const marks = new Set<Group>();
  const render = () => {
    camera.updateMatrixWorld();
    const pixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / (stage.clientHeight || 1);
    // How far in front of the camera each is, so one of its units is a pixel there.
    for (const m of marks) m.scale.setScalar(Math.max(-m.position.clone().applyMatrix4(camera.matrixWorldInverse).z, 1e-9) * pixel);
    if (isCut) {
      camera.layers.set(SOLID);
      for (const count of counts) {
        scene.overrideMaterial = count;
        renderer.render(scene, camera);
        // The first clears the picture; the rest add to it.
        renderer.autoClear = false;
      }
      scene.overrideMaterial = null;
      camera.layers.set(0);
    }
    renderer.render(scene, camera);
    renderer.autoClear = true;
  };
  let frame = 0;
  let gone = false;
  const draw = () => {
    // The page may take a measurement away after the model it was on.
    if (gone) return;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  };
  const reset = () => {
    // The whole model in view, whichever way the panel is narrow.
    const up = (camera.fov * Math.PI) / 360;
    const half = Math.min(up, Math.atan(Math.tan(up) * camera.aspect));
    controls.target.set(0, size.y / 2, 0);
    camera.position.copy(FROM).multiplyScalar((radius * 1.05) / Math.sin(half)).add(controls.target);
    controls.update();
    draw();
  };
  controls.addEventListener('change', draw);

  let touched = false;
  controls.addEventListener('start', () => (touched = true));
  const fit = () => {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // Framed again as the panel changes, until the person has turned it themselves.
    if (!touched) reset();
    // At once: the new size emptied the canvas, and the next frame would come after an empty one was shown.
    render();
  };
  stage.appendChild(canvas);
  const watch = new ResizeObserver(fit);
  watch.observe(stage);
  fit();
  let picked: ((at: Picked) => void) | null = null;
  let ended: ((at: End) => void) | null = null;
  /** The press that may become a click; null once it can't: it slipped, or a second finger came. */
  let press: { id: number; x: number; y: number } | null = null;
  const down = new Set<number>();
  canvas.addEventListener('pointerdown', (e) => {
    down.add(e.pointerId);
    press = down.size === 1 && e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > (e.pointerType === 'mouse' ? SLIP.mouse : SLIP.touch)) press = null;
  });
  canvas.addEventListener('pointercancel', (e) => {
    down.delete(e.pointerId);
    press = null;
  });
  canvas.addEventListener('pointerup', (e) => {
    down.delete(e.pointerId);
    const clicked = press?.id === e.pointerId;
    press = null;
    if (!clicked || !(picked || ended)) return;
    const r = canvas.getBoundingClientRect();
    const [x, y] = [((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2];
    const cut = isCut ? plane : null;
    if (ended) {
      const reach = 2 * (e.pointerType === 'mouse' ? REACH.mouse : REACH.touch);
      const at = pickCorner(placed, camera, x, y, { x: reach / r.width, y: reach / r.height }, cut);
      if (at) ended(at);
      return;
    }
    const at = pickPoint(placed, camera, x, y, cut);
    if (at) picked?.(at);
  });
  // The browser may take the graphics card back (a phone does, in the background); three.js
  // sets it up again, all but the surroundings, which were drawn on it.
  canvas.addEventListener('webglcontextrestored', () => {
    surroundings.dispose();
    surroundings = surround();
    draw();
  });

  const show = (parts: Object3D[]) => {
    const pixelSized = parts.filter((p) => p instanceof Group);
    for (const p of pixelSized) marks.add(p);
    scene.add(...parts);
    draw();
    return () => {
      if (!parts[0]?.parent) return;
      for (const p of pixelSized) marks.delete(p);
      for (const p of parts) {
        p.removeFromParent();
        free(p);
      }
      draw();
    };
  };

  return {
    grid: step,
    onPick: (then) => (picked = then),
    mark: (at, n) => show([marker(at, n)]),
    onEnd: (then) => (ended = then),
    measure: (ends) => show([...(ends.length > 1 ? endLine(ends[0]!, ends[1]!) : []), ...ends.map(endDot)]),
    cut(axis, depth) {
      const cut = cutAt(placed, axis, depth);
      plane.copy(cut.plane);
      isCut = face.visible = true;
      for (const m of materials) m.clippingPlanes = [plane];
      plane.projectPoint(new Vector3(0, size.y / 2, 0), face.position);
      face.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), plane.normal);
      draw();
      return cut.at;
    },
    uncut() {
      isCut = face.visible = false;
      for (const m of materials) m.clippingPlanes = null;
      draw();
    },
    reset: () => {
      touched = false;
      reset();
    },
    dispose() {
      gone = true;
      cancelAnimationFrame(frame);
      watch.disconnect();
      controls.dispose();
      free(scene);
      for (const m of counts) m.dispose();
      surroundings.dispose();
      renderer.dispose();
      // A browser keeps only so many of these; the next model needs one.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
