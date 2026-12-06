import * as THREE from "three";

export type CompanySceneInput = { x: number; y: number; scroll: number; active: number; motion: boolean };

/** Self-hosted geometry only: no scene service, external assets, tracking or model requests. */
export function createCompanyScene(canvas: HTMLCanvasElement, onFailure: () => void) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.45;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, .1, 40);
  camera.position.set(0, 1.1, 9.7);
  camera.lookAt(0, 0, 0);
  scene.add(new THREE.HemisphereLight(0xf5fff2, 0x46564a, 3));
  const key = new THREE.DirectionalLight(0xfff1d7, 5);
  key.position.set(-3, 5, 6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xb8edcc, 4);
  rim.position.set(4, 1, -3);
  scene.add(rim);

  const sculpture = new THREE.Group();
  scene.add(sculpture);
  const forest = new THREE.MeshStandardMaterial({ color: 0x245c46, metalness: .48, roughness: .25 });
  const sage = new THREE.MeshStandardMaterial({ color: 0x9ebd9f, metalness: .25, roughness: .38 });
  const ivory = new THREE.MeshStandardMaterial({ color: 0xf4edce, metalness: .2, roughness: .3 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xd4b35e, metalness: .6, roughness: .3 });
  const ringGeometry = new THREE.TorusGeometry(1.43, .18, 24, 120);
  const rings = [forest, sage, ivory].map((material, index) => {
    const ring = new THREE.Mesh(ringGeometry, material);
    ring.rotation.set(.7 + index * .78, index * .95, -.4 + index * .35);
    sculpture.add(ring);
    return ring;
  });
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(.63, 1), gold);
  sculpture.add(core);
  const coreWire = new THREE.Mesh(new THREE.IcosahedronGeometry(.66, 1), new THREE.MeshBasicMaterial({ color: 0xfff5d4, wireframe: true, transparent: true, opacity: .25 }));
  core.add(coreWire);

  // Bevelled physical tokens hold the six roles around a shared company context.
  const shape = new THREE.Shape();
  const edge = .24;
  const radius = .075;
  shape.moveTo(-edge + radius, -edge);
  shape.lineTo(edge - radius, -edge);
  shape.quadraticCurveTo(edge, -edge, edge, -edge + radius);
  shape.lineTo(edge, edge - radius);
  shape.quadraticCurveTo(edge, edge, edge - radius, edge);
  shape.lineTo(-edge + radius, edge);
  shape.quadraticCurveTo(-edge, edge, -edge, edge - radius);
  shape.lineTo(-edge, -edge + radius);
  shape.quadraticCurveTo(-edge, -edge, -edge + radius, -edge);
  const tokenGeometry = new THREE.ExtrudeGeometry(shape, { depth: .28, bevelEnabled: true, bevelSegments: 3, steps: 1, bevelSize: .055, bevelThickness: .055, curveSegments: 8 });
  tokenGeometry.center();
  const tokens = Array.from({ length: 6 }, (_, index) => {
    const material = new THREE.MeshStandardMaterial({ color: index % 2 ? 0xe7eddb : 0x668d70, roughness: .26, metalness: .3 });
    const token = new THREE.Mesh(tokenGeometry, material);
    const angle = index * Math.PI / 3;
    const position = new THREE.Vector3(Math.cos(angle) * 2.2, Math.sin(angle) * 1.8, Math.sin(angle * 2) * .6);
    token.position.copy(position);
    token.rotation.set(.4, -.3, angle * .3);
    sculpture.add(token);
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3().copy(position).multiplyScalar(.4), new THREE.Vector3(position.x * .9, position.y * .4, -.6), position);
    const connection = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, .009, 5, false), new THREE.MeshBasicMaterial({ color: 0x6b8c71, transparent: true, opacity: .28 }));
    sculpture.add(connection);
    return { token, material, position, connection };
  });

  const ground = new THREE.Group();
  for (const size of [1.5, 2.3, 3.2]) {
    const circle = new THREE.Mesh(new THREE.TorusGeometry(size, .006, 4, 100), new THREE.MeshBasicMaterial({ color: 0x8eaa8c, transparent: true, opacity: .23 }));
    circle.rotation.x = Math.PI / 2;
    ground.add(circle);
  }
  ground.position.y = -2.15;
  scene.add(ground);

  let input: CompanySceneInput = { x: 0, y: 0, scroll: 0, active: 0, motion: true };
  let visible = true;
  let disposed = false;
  let frame = 0;
  let elapsed = 0;
  let lastTime = 0;
  const draw = (time: number) => {
    frame = 0;
    if (disposed || !visible || document.hidden) { lastTime = 0; return; }
    const delta = lastTime ? Math.min((time - lastTime) / 1000, .05) : 0;
    lastTime = time;
    if (input.motion) elapsed += delta;
    const targetY = input.x * .3 + input.scroll * .7;
    const targetX = input.y * .15;
    sculpture.rotation.y = THREE.MathUtils.lerp(sculpture.rotation.y, targetY, .07);
    sculpture.rotation.x = THREE.MathUtils.lerp(sculpture.rotation.x, targetX, .07);
    sculpture.position.y = input.motion ? Math.sin(elapsed * .65) * .065 : 0;
    rings.forEach((ring, index) => {
      ring.rotation.z = -.4 + index * .35 + elapsed * .09 * (index % 2 ? -1 : 1);
    });
    core.rotation.y = elapsed * .18;
    tokens.forEach(({ token, material, position, connection }, index) => {
      const selected = index === input.active;
      token.position.copy(position).multiplyScalar(1 + input.scroll * .2);
      token.position.y += input.motion ? Math.sin(elapsed * .8 + index) * .08 : 0;
      token.rotation.y = -.3 + elapsed * .12;
      token.scale.setScalar(selected ? 1.25 : 1);
      material.emissive.setHex(selected ? 0x416c42 : 0x000000);
      material.emissiveIntensity = .4;
      connection.visible = input.scroll < .2;
    });
    renderer.render(scene, camera);
    if (input.motion) frame = requestAnimationFrame(draw);
  };
  const schedule = () => { if (!frame && !disposed) frame = requestAnimationFrame(draw); };
  const resize = new ResizeObserver(([entry]) => {
    if (!entry || disposed) return;
    const { width, height } = entry.contentRect;
    if (width <= 0 || height <= 0) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    schedule();
  });
  resize.observe(canvas);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    if (visible) schedule();
    else { cancelAnimationFrame(frame); frame = 0; lastTime = 0; }
  });
  observer.observe(canvas);
  const visibility = () => { if (!document.hidden) schedule(); };
  const lost = (event: Event) => { event.preventDefault(); onFailure(); };
  canvas.addEventListener("webglcontextlost", lost);
  document.addEventListener("visibilitychange", visibility);
  schedule();

  return {
    update(next: CompanySceneInput) { input = next; schedule(); },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      document.removeEventListener("visibilitychange", visibility);
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          geometries.add(object.geometry);
          for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
        }
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
