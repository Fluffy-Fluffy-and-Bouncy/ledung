// Draws a loaded 3D model (issue #545): lights, a ground grid, the camera framed on it, and orbit, zoom and pan. In the
// page's lazy 3D part. It draws only when something moved, so an open model costs nothing while it is looked at.
import {
  Box3, Color, DirectionalLight, GridHelper, Group, HemisphereLight, Material, Mesh, PerspectiveCamera, PMREMGenerator, Scene, Texture, Vector3, WebGLRenderer, type Object3D,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ModelProblem } from './model3d.ts';
import { gridStep, type LoadedModel } from './model3dFile.ts';

export interface ModelScene {
  /** Back to how it opened. */
  reset(): void;
  /** The grid's square, in the file's unit. */
  grid: number;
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

/** Where the camera looks from at first: in front, to the right and a little above, as CAD programs open a part. */
const FROM = new Vector3(0.75, 0.6, 1).normalize();

/** Shows `model` in `stage`, filling it; the background is the stage's own, so it follows the theme. */
export function showModel(stage: HTMLElement, label: string, model: LoadedModel): ModelScene {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true });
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

  // Turned so its own up is up, then set down on the grid, its middle over the grid's.
  const turned = new Group().add(model.object);
  if (model.up === 'z') turned.rotation.x = -Math.PI / 2;
  const placed = new Group().add(turned);
  placed.updateMatrixWorld(true);
  const box = new Box3().setFromObject(placed, true);
  const size = box.getSize(new Vector3());
  const middle = box.getCenter(new Vector3());
  placed.position.set(-middle.x, -box.min.y, -middle.z);
  scene.add(placed);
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

  let frame = 0;
  const draw = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      renderer.render(scene, camera);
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
    renderer.render(scene, camera);
  };
  stage.appendChild(canvas);
  const watch = new ResizeObserver(fit);
  watch.observe(stage);
  fit();
  // The browser may take the graphics card back (a phone does, in the background); three.js
  // sets it up again, all but the surroundings, which were drawn on it.
  canvas.addEventListener('webglcontextrestored', () => {
    surroundings.dispose();
    surroundings = surround();
    draw();
  });

  return {
    grid: step,
    reset: () => {
      touched = false;
      reset();
    },
    dispose() {
      cancelAnimationFrame(frame);
      watch.disconnect();
      controls.dispose();
      free(scene);
      surroundings.dispose();
      renderer.dispose();
      // A browser keeps only so many of these; the next model needs one.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
