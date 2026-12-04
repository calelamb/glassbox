import {
  AmbientLight, BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DirectionalLight, EdgesGeometry,
  Float32BufferAttribute, Group, HemisphereLight, Line, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, OrthographicCamera, PlaneGeometry, RingGeometry, Scene, SphereGeometry,
  Vector3, WebGLRenderer,
} from 'three';
import { ActorPositions, kindColors, resourceNode, targetIdentity, visualMotion } from './model';
import type { Event, MapNode, Point } from './model';

type DrawNode = MapNode & { active: boolean; selected: boolean; waiting: boolean; offset: Point };
type Trace = { event: Event; from: Point; to: Point; color: string; progress: number; alpha: number };
type Frame = { nodes: DrawNode[]; traces: Trace[] };
type Surface = { render(frame: Frame): void; resize(width: number, height: number, detail: boolean): void; project(point: Point): [number, number] };
const V = (point: Point) => new Vector3(...point);
const clamp = (value: number, minimum = 0, maximum = 1) => Math.min(maximum, Math.max(minimum, value));
const interpolate = (from: Point, to: Point, amount: number): Point => [from[0] + (to[0] - from[0]) * amount,
  from[1] + (to[1] - from[1]) * amount, from[2] + (to[2] - from[2]) * amount];
const framePoint = (node: DrawNode): Point => [node.point[0] + node.offset[0], node.point[1] + node.offset[1], node.point[2] + node.offset[2]];

function motionGeometry(event: Event, actor: Point): { from: Point; to: Point; color: string } {
  const motion = visualMotion(event);
  const resource = resourceNode(event)?.point;
  const from: Point = [actor[0], 0.72, actor[2]];
  const to: Point = resource ? [resource[0], 0.72, resource[2]] : [actor[0] + 0.68, 0.72, actor[2] - 0.30];
  const color = motion === 'denial' ? '#ff8185' : motion === 'failure' ? '#f8ad84' : kindColors[event.kind];
  if (motion === 'denial') {
    const wallZ = to[0] > 3.8 ? interpolate(from, to, (3.8 - from[0]) / (to[0] - from[0]))[2] : to[2];
    return { from, to: [3.8, 1.04, clamp(wallZ, -2.7, 2.7)], color };
  }
  if (motion === 'response' || motion === 'read') return { from: to, to: from, color };
  return { from, to, color };
}

function cameraFor(width: number, height: number, detail: boolean) {
  const aspect = width / height;
  const worldW = detail ? 12.4 : 13.75;
  const worldH = Math.max(detail ? 8.4 : 8.55, worldW / aspect);
  const camera = new OrthographicCamera(-worldH * aspect / 2, worldH * aspect / 2, worldH / 2, -worldH / 2, 0.1, 100);
  camera.position.set(11.5, 9.5, 13);
  camera.lookAt(0.65, 1.12, 0);
  camera.updateMatrixWorld();
  return camera;
}

function pointProjector(camera: OrthographicCamera, width: number, height: number) {
  return (point: Point): [number, number] => {
    const ndc = V(point).project(camera);
    return [(ndc.x + 1) * width / 2, (1 - ndc.y) * height / 2];
  };
}

function meshBox(x: number, y: number, z: number, color: string) {
  return new Mesh(new BoxGeometry(x, y, z), new MeshStandardMaterial({ color, roughness: .68, metalness: .12 }));
}

function edges(mesh: Mesh, color: string, opacity: number) {
  const edge = new LineSegments(new EdgesGeometry(mesh.geometry), new LineBasicMaterial({ color, opacity, transparent: opacity < 1 }));
  mesh.add(edge);
  return edge;
}

function line(points: Point[], color: string, opacity = 1) {
  const shape = new BufferGeometry().setFromPoints(points.map(V));
  return new Line(shape, new LineBasicMaterial({ color, opacity, transparent: opacity < 1, depthWrite: false }));
}

function ring(radius: number, width: number, color: string, opacity: number) {
  const mesh = new Mesh(new RingGeometry(radius - width, radius, 40), new MeshBasicMaterial({ color, opacity, transparent: opacity < 1, depthWrite: false }));
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

function staticScene(scene: Scene) {
  scene.add(new AmbientLight('#8fb2c6', .45), new HemisphereLight('#c7eeff', '#465575', 1.7));
  const key = new DirectionalLight('#bde8ff', 2.5);
  key.position.set(1, 7, 5);
  scene.add(key);
  const underside = meshBox(8.05, .27, 6.25, '#1b2e43');
  underside.position.y = -.235;
  edges(underside, '#466779', .67);
  scene.add(underside);
  const floor = meshBox(7.61, .12, 5.82, '#294356');
  floor.position.y = -.06;
  edges(floor, '#6c94a7', .60);
  scene.add(floor);
  const grid = [];
  for (let x = -3.55; x <= 3.56; x += .51) grid.push(x, .007, -2.91, x, .007, 2.91);
  for (let z = -2.66; z <= 2.67; z += .48) grid.push(-3.8, .007, z, 3.8, .007, z);
  const gridGeometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(grid, 3));
  scene.add(new LineSegments(gridGeometry, new LineBasicMaterial({ color: '#7baabb', transparent: true, opacity: .21, depthWrite: false })));

  const wallMat = new MeshBasicMaterial({ color: '#4b778d', transparent: true, opacity: .12, depthWrite: false, side: 2 });
  const rear = new Mesh(new PlaneGeometry(7.6, 2.9), wallMat);
  rear.position.set(0, 1.45, -2.9);
  const left = new Mesh(new PlaneGeometry(5.8, 2.9), wallMat);
  left.position.set(-3.8, 1.45, 0);
  left.rotation.y = Math.PI / 2;
  scene.add(rear, left);
  for (const height of [0, 2.9]) {
    const opacity = height ? .59 : .84;
    scene.add(line([[-3.8, height, 2.9], [-3.8, height, -2.9], [3.8, height, -2.9]], '#79c0d0', opacity));
    scene.add(line([[-3.8, height, 2.9], [3.8, height, 2.9], [3.8, height, -2.9]], '#78b6c5', height ? .22 : .65));
  }
  for (const x of [-3.8, 3.8]) {
    for (const z of [-2.9, 2.9]) {
      const strong = x === -3.8 || z === -2.9;
      if (strong) scene.add(line([[x, 0, z], [x, 2.9, z]], '#80b7ca', .57));
      else {
        scene.add(line([[x, 0, z], [x, .52, z]], '#80b7ca', .57));
        scene.add(line([[x, 2.48, z], [x, 2.9, z]], '#80b7ca', .34));
      }
      for (const y of [.04, 2.9]) {
        scene.add(line([[x - .14, y, z], [x, y, z], [x, y + (y < 1 ? .15 : -.15), z]], '#a9deea', .86));
      }
    }
  }
  for (let z = -2.4; z <= 2.6; z += .82) {
    scene.add(line([[3.82, .015, z], [4.05, .015, z]], '#7ab3c7', .64));
    scene.add(line([[5.05, .015, z], [5.16, .015, z]], '#496b8a', .52));
  }
  scene.add(line([[4.05, .015, -2.9], [4.05, .015, 2.9]], '#669eb5', .28));

  const plinth = meshBox(1.5, .07, 1.5, '#284254');
  plinth.position.set(-.16, .035, .04);
  edges(plinth, '#608e9e', .63);
  scene.add(plinth);
  const center = ring(.36, .021, '#6096a8', .44);
  center.position.set(-.16, .074, .04);
  scene.add(center);
  scene.add(line([[-.43, .077, .04], [.11, .077, .04]], '#6096a8', .37));
  scene.add(line([[-.16, .077, -.23], [-.16, .077, .31]], '#6096a8', .37));
}

function createNode(node: MapNode) {
  const group = new Group();
  const color = node.color;
  const colored: Mesh[] = [];
  const grounding = new Mesh(new CylinderGeometry(node.place === 'actor' ? .39 : .31, node.place === 'actor' ? .39 : .31, .055, 6),
    new MeshStandardMaterial({ color: '#173142', roughness: .72 }));
  grounding.position.y = .06;
  group.add(grounding);
  edges(grounding, color, .55);
  if (node.place === 'actor' && node.agent) {
    const body = meshBox(.4, .35, .32, color);
    body.position.y = .34;
    const head = meshBox(.54, .32, .36, color);
    head.position.y = .67;
    const visor = meshBox(.34, .092, .016, '#15323c');
    visor.position.set(.02, .67, .188);
    const eye = meshBox(.145, .029, .02, '#e1fff6');
    eye.position.set(.06, .67, .206);
    group.add(body, head, visor, eye, line([[.10, .83, 0], [.10, 1, 0]], color, .8));
    const tip = new Mesh(new SphereGeometry(.045, 7, 5), new MeshBasicMaterial({ color }));
    tip.position.set(.10, 1, 0);
    group.add(tip);
    colored.push(head, body);
    edges(head, '#cfedf0', .39);
  } else if (node.place === 'actor') {
    const shell = meshBox(.52, .57, .44, color);
    shell.position.y = .42;
    const front = meshBox(.39, .25, .019, '#193044');
    front.position.set(0, .49, .229);
    const display = meshBox(.133, .036, .018, color);
    display.position.set(.04, .47, .248);
    const status = meshBox(.044, .044, .018, '#e5fff6');
    status.position.set(-.105, .51, .248);
    group.add(shell, front, display, status);
    edges(shell, '#cae2ed', .44);
    colored.push(shell);
  } else if (node.place === 'file') {
    const file = meshBox(.36, .49, .10, color);
    file.rotation.y = -.21;
    file.position.y = .35;
    group.add(file);
    edges(file, '#d4fff5', .52);
    colored.push(file);
    for (let index = 0; index < 3; index++) {
      const glyph = meshBox(index === 0 ? .19 : .14, .018, .014, '#315466');
      glyph.position.set(.012, .43 - index * .075, .066);
      group.add(glyph);
    }
  } else if (node.place === 'endpoint') {
    const server = meshBox(.49, .46, .51, color);
    server.position.y = .34;
    edges(server, '#c9e2ff', .62);
    group.add(server);
    colored.push(server);
    for (let index = 0; index < 2; index++) {
      group.add(line([[-.15, .30 + index * .11, .261], [.10, .30 + index * .11, .261]], '#234566'));
    }
  } else {
    const crate = meshBox(.49, .37, .50, color);
    crate.position.y = .29;
    edges(crate, '#c9d8ee', .55);
    group.add(crate);
    colored.push(crate);
    if (node.place === 'mount') {
      const slot = meshBox(.29, .068, .024, '#3a365a');
      slot.position.set(0, .31, .259);
      group.add(slot);
    }
  }
  const halo = ring(.54, .028, color, .74);
  halo.position.y = .011;
  group.add(halo);
  return { group, halo, colored };
}

function webGLSurface(container: HTMLElement): Surface {
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setClearColor('#101622', 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6));
  container.append(renderer.domElement);
  const scene = new Scene();
  staticScene(scene);
  let camera = cameraFor(1, 1, false);
  let project = pointProjector(camera, 1, 1);
  const allNodes = new Map<string, ReturnType<typeof createNode>>();
  const transients = new Group();
  scene.add(transients);
  const ball = new SphereGeometry(.105, 10, 7);
  const arrow = new ConeGeometry(.13, .27, 4);
  const solid = new Map<string, MeshBasicMaterial>();
  const getColor = (color: string) => {
    let material = solid.get(color);
    if (!material) {
      material = new MeshBasicMaterial({ color });
      solid.set(color, material);
    }
    return material;
  };

  return {
    project: (point) => project(point),
    resize(width, height, detail) {
      camera = cameraFor(width, height, detail);
      renderer.setSize(width, height, false);
      project = pointProjector(camera, width, height);
    },
    render(frame) {
      const incoming = new Set(frame.nodes.map(({ id, place }) => `${place}:${id}`));
      for (const [id, node] of allNodes) {
        if (incoming.has(id)) continue;
        scene.remove(node.group);
        node.group.traverse((item) => {
          if (item instanceof Mesh || item instanceof Line) {
            item.geometry.dispose();
            if (!Array.isArray(item.material)) item.material.dispose();
          }
        });
        allNodes.delete(id);
      }
      for (const node of frame.nodes) {
        const id = `${node.place}:${node.id}`;
        let object = allNodes.get(id);
        if (!object) {
          object = createNode(node);
          allNodes.set(id, object);
          scene.add(object.group);
        }
        object.group.position.copy(V(framePoint(node)));
        object.halo.visible = node.active || node.selected || node.waiting;
        for (const mesh of object.colored) {
          (mesh.material as MeshStandardMaterial).emissive.copy(new Color(node.color));
          (mesh.material as MeshStandardMaterial).emissiveIntensity = node.active ? .26 : node.selected ? .15 : .02;
        }
      }
      for (const child of transients.children) {
        if (child instanceof Line) {
          child.geometry.dispose();
          (child.material as LineBasicMaterial).dispose();
        } else if (child instanceof Mesh && child.geometry !== ball && child.geometry !== arrow) {
          child.geometry.dispose();
          (child.material as MeshBasicMaterial).dispose();
        }
      }
      transients.clear();
      for (const trace of frame.traces) {
        const motion = visualMotion(trace.event);
        const marker = interpolate(trace.from, trace.to, motion === 'denial' ? clamp(trace.progress / .64) : trace.progress);
        const lift = motion === 'read' || motion === 'write' ? Math.sin(trace.progress * Math.PI) * .23 : 0;
        marker[1] += lift;
        if (motion === 'failure' || motion === 'request' || motion === 'response' || motion === 'denial' || motion === 'local') {
          transients.add(line([trace.from, trace.to], trace.color, trace.alpha * .37));
        }
        if (motion === 'denial' && trace.progress >= .64) {
          const [x, y, z] = trace.to;
          const strokes = [
            line([[x, y - .22, z - .23], [x, y + .22, z + .23]], trace.color, trace.alpha),
            line([[x, y + .22, z - .23], [x, y - .22, z + .23]], trace.color, trace.alpha),
          ];
          for (const stroke of strokes) {
            stroke.material.depthTest = false;
            stroke.renderOrder = 5;
            transients.add(stroke);
          }
          const warning = ring(.44 + trace.progress * .10, .04, trace.color, trace.alpha);
          warning.position.set(x, .02, z);
          transients.add(warning);
          continue;
        }
        if (motion === 'write') {
          const pulse = ring(.18 + trace.progress * .48, .04, trace.color, trace.alpha);
          pulse.position.set(trace.to[0], .02, trace.to[2]);
          transients.add(pulse);
        }
        const directional = motion === 'request' || motion === 'response';
        const pulse = new Mesh(directional ? arrow : ball, getColor(trace.color));
        pulse.position.copy(V(marker));
        if (directional) pulse.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), V(trace.to).sub(V(trace.from)).normalize());
        transients.add(pulse);
      }
      renderer.render(scene, camera);
    },
  };
}

function canvasSurface(container: HTMLElement): Surface {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas rendering unavailable');
  container.append(canvas);
  let width = 1;
  let height = 1;
  let ratio = 1;
  let camera = cameraFor(1, 1, false);
  let project = pointProjector(camera, 1, 1);
  function polygon(points: Point[], fill: string, stroke?: string) {
    const [first, ...rest] = points.map(project);
    context!.beginPath();
    context!.moveTo(...first);
    for (const point of rest) context!.lineTo(...point);
    if (fill) {
      context!.closePath();
      context!.fillStyle = fill;
      context!.fill();
    }
    if (stroke) {
      context!.strokeStyle = stroke;
      context!.stroke();
    }
  }
  function cube(x: number, y: number, z: number, w: number, h: number, d: number, fill: string, edge: string) {
    const x0 = x - w / 2;
    const x1 = x + w / 2;
    const z0 = z - d / 2;
    const z1 = z + d / 2;
    polygon([[x1, y + h, z0], [x1, y + h, z1], [x1, y, z1], [x1, y, z0], [x1, y + h, z0]], fill, edge);
    context!.globalAlpha *= .7;
    polygon([[x0, y + h, z1], [x1, y + h, z1], [x1, y, z1], [x0, y, z1], [x0, y + h, z1]], fill, edge);
    context!.globalAlpha /= .7;
    polygon([[x0, y + h, z0], [x1, y + h, z0], [x1, y + h, z1], [x0, y + h, z1], [x0, y + h, z0]], fill, edge);
  }
  function circle(point: Point, radius: number, color: string, fill = false) {
    const center = project(point);
    context!.beginPath();
    context!.ellipse(center[0], center[1], radius, fill ? radius : radius * .57, 0, 0, 2 * Math.PI);
    if (fill) {
      context!.fillStyle = color;
      context!.fill();
    } else {
      context!.strokeStyle = color;
      context!.stroke();
    }
  }
  return {
    project: (point) => project(point),
    resize(nextWidth, nextHeight, detail) {
      width = nextWidth;
      height = nextHeight;
      ratio = Math.min(devicePixelRatio, 1.6);
      canvas.width = Math.floor(width * ratio);
      canvas.height = Math.floor(height * ratio);
      camera = cameraFor(width, height, detail);
      project = pointProjector(camera, width, height);
    },
    render(frame) {
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.lineWidth = 1;
      cube(0, -.34, 0, 8.05, .26, 6.25, '#1b2e43', '#37566a');
      cube(0, -.075, 0, 7.6, .075, 5.8, '#294453', '#587888');
      for (let x = -3.55; x <= 3.56; x += .51) polygon([[x, .01, -2.9], [x, .01, 2.9]], '', '#4f788855');
      for (let z = -2.66; z <= 2.67; z += .48) polygon([[-3.8, .01, z], [3.8, .01, z]], '', '#4f788855');
      polygon([[-3.8, 0, -2.9], [3.8, 0, -2.9], [3.8, 2.9, -2.9], [-3.8, 2.9, -2.9], [-3.8, 0, -2.9]], '#5dbbdd12', '#6eb8ca88');
      polygon([[-3.8, 0, 2.9], [-3.8, 0, -2.9], [-3.8, 2.9, -2.9], [-3.8, 2.9, 2.9], [-3.8, 0, 2.9]], '#5dbbdd12', '#6eb8ca88');
      polygon([[-3.8, 2.9, 2.9], [3.8, 2.9, 2.9], [3.8, 2.9, -2.9]], '', '#8cbbcf55');
      polygon([[4.05, .01, -2.9], [4.05, .01, 2.9]], '', '#6397b078');
      cube(-.16, .008, .04, 1.45, .067, 1.45, '#294555', '#658b99');
      circle([-.16, .077, .04], 11, '#6096a8');
      for (const node of frame.nodes.slice().sort((a, b) => a.point[0] + a.point[2] - b.point[0] - b.point[2])) {
        const [x, y, z] = framePoint(node);
        const color = node.color;
        const scale = Math.min(width / 12, height / 7.6);
        cube(x, y, z, .65, .07, .65, '#163141', color);
        if (node.active || node.selected || node.waiting) circle([x, y + .02, z], scale * .52, color);
        if (node.agent) {
          cube(x, y + .10, z, .39, .43, .34, color, '#c7ecdf77');
          cube(x, y + .47, z, .56, .29, .43, color, '#c7ecdf99');
          polygon([[x, y + .76, z], [x, y + 1.01, z]], '', color);
          circle([x, y + 1.01, z], 2, color, true);
          polygon([[x - .17, y + .63, z + .22], [x + .19, y + .63, z + .22]], '', '#182b38');
        } else {
          cube(x, y + .07, z, node.place === 'file' ? .36 : .48, node.place === 'actor' ? .59 : .4, node.place === 'file' ? .12 : .48, color, '#c7ecdf77');
        }
      }
      for (const trace of frame.traces) {
        const motion = visualMotion(trace.event);
        const factor = motion === 'denial' ? clamp(trace.progress / .64) : trace.progress;
        const marker = interpolate(trace.from, trace.to, factor);
        context.globalAlpha = trace.alpha * .56;
        polygon([trace.from, trace.to], '', trace.color);
        context.globalAlpha = trace.alpha;
        if (motion === 'denial' && trace.progress >= .64) {
          const [x, y] = project(trace.to);
          context.beginPath();
          context.moveTo(x - 6, y - 6);
          context.lineTo(x + 6, y + 6);
          context.moveTo(x + 6, y - 6);
          context.lineTo(x - 6, y + 6);
          context.strokeStyle = trace.color;
          context.stroke();
          circle([trace.to[0], .013, trace.to[2]], 18, trace.color);
        } else if (motion === 'request' || motion === 'response') {
          const [x, y] = project(marker);
          const [sx, sy] = project(trace.from);
          const [ex, ey] = project(trace.to);
          const angle = Math.atan2(ey - sy, ex - sx);
          context.save();
          context.translate(x, y);
          context.rotate(angle);
          context.beginPath();
          context.moveTo(6, 0);
          context.lineTo(-4, -4);
          context.lineTo(-4, 4);
          context.closePath();
          context.fillStyle = trace.color;
          context.fill();
          context.restore();
        } else {
          circle(marker, motion === 'write' ? 4.7 : 3.5, trace.color, true);
          if (motion === 'write') circle([trace.to[0], .012, trace.to[2]], 15 * trace.progress + 3, trace.color);
        }
        context.globalAlpha = 1;
      }
    },
  };
}

const DURATION = 650;
export class GlassScene {
  private surface: Surface;
  private sceneElement: HTMLElement;
  private labelElement: HTMLElement;
  private labels = new Map<string, HTMLButtonElement>();
  private hitTargets = new Map<string, HTMLButtonElement>();
  private nodes: MapNode[] = [];
  private positions = new ActorPositions();
  private waiting = new Set<string>();
  private selected?: Event;
  private zoom = 1;
  private traces: { event: Event; start: number }[] = [];
  private paints: Event[] = [];
  private pendingFrame = 0;
  private reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private lastDraw = 0;
  private onPick: (node: MapNode) => void;
  private onTrace: (event: Event) => void;
  private hint: HTMLElement;
  frameCount = 0;

  constructor(scene: HTMLElement, labels: HTMLElement, hint: HTMLElement, onPick: (node: MapNode) => void, onTrace: (event: Event) => void) {
    this.sceneElement = scene;
    this.labelElement = labels;
    this.hint = hint;
    this.onPick = onPick;
    this.onTrace = onTrace;
    try {
      this.surface = new URLSearchParams(location.search).get('renderer') === 'canvas' ? canvasSurface(scene) : webGLSurface(scene);
      scene.dataset.renderer = new URLSearchParams(location.search).get('renderer') === 'canvas' ? 'canvas' : 'three';
    } catch {
      this.surface = canvasSurface(scene);
      scene.dataset.renderer = 'canvas';
    }
    new ResizeObserver(() => this.resize()).observe(scene);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.pendingFrame) {
        cancelAnimationFrame(this.pendingFrame);
        this.pendingFrame = 0;
      }
      this.invalidate();
    });
    this.resize();
  }

  private resize() {
    const bounds = this.sceneElement.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    this.surface.resize(bounds.width, bounds.height, this.zoom > 1);
    this.invalidate();
  }

  resetPositions() { this.positions = new ActorPositions(); }
  observeActor(id: string) { this.positions.reserve(id); }

  set(nodes: MapNode[], waiting: Set<string>, selected: Event | undefined, zoom: number) {
    const resized = (zoom > 1) !== (this.zoom > 1);
    this.nodes = nodes.map((node) => node.place === 'actor' ? { ...node, point: this.positions.reserve(node.id) } : node);
    this.waiting = waiting;
    this.selected = selected;
    this.zoom = zoom;
    if (resized) this.resize();
    this.invalidate();
  }

  pulse(events: Event[], paint = true) {
    if (!events.length || document.hidden) return;
    const distinct = new Map<string, Event>();
    for (const event of events) {
      if (/metric|capture|lifecycle/.test(event.kind)) continue;
      distinct.set([event.actor.id, event.kind, event.operation, event.phase, targetIdentity(event), event.outcome].join('\x00'), event);
    }
    const now = performance.now();
    const recent = [...distinct.values()].slice(-11);
    if (recent.length) {
      this.traces = this.traces.concat(recent.map((event) => ({ event, start: now }))).slice(-17);
    }
    if (paint) this.paints = this.paints.concat(events).slice(-2048);
    this.invalidate();
  }

  stop() { this.traces = []; this.paints = []; this.invalidate(); }

  private invalidate() {
    if (!this.pendingFrame && !document.hidden) this.pendingFrame = requestAnimationFrame(this.draw);
  }

  private draw = (now: number) => {
    this.pendingFrame = 0;
    if (document.hidden) return;
    if (this.traces.length && now - this.lastDraw < 25 && !this.paints.length) {
      this.invalidate();
      return;
    }
    const paintStart = performance.now();
    this.lastDraw = now;
    this.traces = this.traces.filter(({ start }) => now - start < DURATION);
    const tracks = new Map<string, { event: Event; progress: number }>();
    for (const trace of this.traces) tracks.set(trace.event.actor.id, { event: trace.event, progress: clamp((now - trace.start) / DURATION) });
    const nodes: DrawNode[] = this.nodes.map((node) => {
      const track = node.place === 'actor' && tracks.get(node.id);
      const selected = node.place === 'actor' ? node.id === this.selected?.actor.id : this.selected && node.id === targetIdentity(this.selected);
      const sameTarget = this.traces.some(({ event }) => targetIdentity(event) === node.id);
      let offset: Point = [0, 0, 0];
      if (track && !this.reduced.matches) {
        const geometry = motionGeometry(track.event, this.positions.reserve(track.event.actor.id));
        const motion = visualMotion(track.event);
        const other = motion === 'read' || motion === 'response' ? geometry.from : geometry.to;
        const distance = Math.sin(track.progress * Math.PI) * (motion === 'local' || motion === 'write' || motion === 'read' ? .15 : .045);
        offset = [(other[0] - node.point[0]) * distance, Math.abs(Math.sin(track.progress * Math.PI * 5)) * .055, (other[2] - node.point[2]) * distance];
      }
      return {
        ...node, active: !!track || sameTarget, selected: !!selected, waiting: node.place === 'actor' && this.waiting.has(node.id), offset,
      };
    });
    const traces = this.traces.map(({ event, start }) => ({
      event, ...motionGeometry(event, this.positions.reserve(event.actor.id)), progress: this.reduced.matches ? .82 : clamp((now - start) / DURATION, .001),
      alpha: clamp((1 - (now - start) / DURATION) * 2.8, .12),
    }));
    if (this.selected?.outcome === 'denied' && !traces.some(({ event }) => event.id === this.selected?.id)) {
      traces.push({ event: this.selected, ...motionGeometry(this.selected, this.positions.reserve(this.selected.actor.id)), progress: .92, alpha: .66 });
    }
    this.surface.render({ nodes, traces });
    this.renderLabels(nodes);
    this.renderHitTargets(traces);
    this.frameCount++;
    this.sceneElement.dataset.frames = String(this.frameCount);
    const frameMs = performance.now() - paintStart;
    const painted = this.paints.splice(0);
    for (const event of painted) {
      window.dispatchEvent(new CustomEvent('glassbox:paint', {
        detail: { id: event.id, receivedAt: event.receivedAt, ts: event.ts, frameMs },
      }));
    }
    if (this.traces.length && !this.reduced.matches) this.invalidate();
    else if (this.traces.length) {
      this.traces = [];
      window.setTimeout(() => this.invalidate(), DURATION);
    }
  };

  private renderHitTargets(traces: Trace[]) {
    const active = new Set<string>();
    if (this.zoom > 1) {
      for (const trace of traces) {
        const motion = visualMotion(trace.event);
        if (motion !== 'request' && motion !== 'response' && motion !== 'denial') continue;
        active.add(trace.event.id);
        const marker = interpolate(trace.from, trace.to, motion === 'denial' ? clamp(trace.progress / .64) : trace.progress);
        const [x, y] = this.surface.project(marker);
        let button = this.hitTargets.get(trace.event.id);
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'trace-hit';
          button.title = motion === 'denial' ? 'Inspect denied call' : `Inspect ${motion}`;
          button.setAttribute('aria-label', button.title);
          button.onclick = () => this.onTrace(trace.event);
          this.labelElement.prepend(button);
          this.hitTargets.set(trace.event.id, button);
        }
        button.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
      }
    }
    for (const [id, button] of this.hitTargets) {
      if (active.has(id)) continue;
      button.remove();
      this.hitTargets.delete(id);
    }
  }

  private renderLabels(nodes: DrawNode[]) {
    const visible = new Set<string>();
    const occupied: [number, number][] = [];
    const positions = nodes.slice().sort((a, b) => Number(b.selected) - Number(a.selected) || Number(b.active) - Number(a.active)
      || Number(b.place === 'actor') - Number(a.place === 'actor'));
    for (const node of positions) {
      if (this.zoom === 1 && !node.active && !node.selected && !node.waiting && node.place !== 'actor') continue;
      const id = `${node.place}:${node.id}`;
      const point = framePoint(node);
      const [x, y] = this.surface.project([point[0], point[1] + (node.place === 'actor' ? 1.12 : .68), point[2]]);
      if (!node.selected && occupied.some(([px, py]) => Math.abs(x - px) < 56 && Math.abs(y - py) < 22)) continue;
      visible.add(id);
      occupied.push([x, y]);
      let label = this.labels.get(id);
      if (!label) {
        label = document.createElement('button');
        label.type = 'button';
        label.className = 'map-label';
        this.labelElement.append(label);
        this.labels.set(id, label);
      }
      label.onclick = () => this.onPick(node);
      label.title = node.label;
      label.textContent = `${node.label}${node.count > 1 && node.active ? ` ×${node.count}` : ''}`;
      label.style.setProperty('--node-color', node.color);
      label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      label.classList.toggle('is-selected', node.selected);
      label.classList.toggle('is-waiting', node.waiting);
    }
    for (const [id, label] of this.labels) {
      if (visible.has(id)) continue;
      label.remove();
      this.labels.delete(id);
    }
    const [x, y] = this.surface.project([4.55, 0, 3.0]);
    this.hint.style.left = `${x.toFixed(1)}px`;
    this.hint.style.top = `${y.toFixed(1)}px`;
  }
}
