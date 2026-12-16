// WhatsWear 3D stage: the day's outfit as floating cards in 3D space.
// Each piece is a glass card; cut-out pieces pop out in front of their card. Drag to look around, tap a card to swap it.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const texCache = new Map();
function loadImage(url) {
  if (!url) return Promise.resolve(null);
  if (texCache.has(url)) return texCache.get(url);
  const p = new Promise(res => { const img = new Image(); img.crossOrigin = "anonymous"; img.onload = () => res(img); img.onerror = () => res(null); img.src = url; });
  texCache.set(url, p); return p;
}
function rounded(x, w, h, r) { x.beginPath(); x.moveTo(r, 0); x.arcTo(w, 0, w, h, r); x.arcTo(w, h, 0, h, r); x.arcTo(0, h, 0, 0, r); x.arcTo(0, 0, w, 0, r); x.closePath(); }

/* the glass card: light frosted panel, label at the bottom; plain photos are drawn inside it */
function cardTexture(img, it, cut) {
  const W = 512, H = 640, c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d");
  rounded(x, W, H, 54); x.save(); x.clip();
  const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, "rgba(255,250,244,.96)"); g.addColorStop(1, "rgba(232,221,208,.92)"); x.fillStyle = g; x.fillRect(0, 0, W, H);
  const r = x.createRadialGradient(W * 0.25, H * 0.15, 10, W * 0.25, H * 0.15, W * 0.9); r.addColorStop(0, "rgba(255,255,255,.7)"); r.addColorStop(1, "rgba(255,255,255,0)"); x.fillStyle = r; x.fillRect(0, 0, W, H);
  if (img && !cut) { const pad = 34, bw = W - pad * 2, bh = H - 150, s = Math.min(bw / img.width, bh / img.height); const dw = img.width * s, dh = img.height * s;
    x.globalCompositeOperation = "multiply"; x.drawImage(img, (W - dw) / 2, pad + (bh - dh) / 2, dw, dh); x.globalCompositeOperation = "source-over"; }
  x.restore();
  x.fillStyle = "#2a201a"; x.font = "800 30px Manrope, system-ui, sans-serif"; x.textAlign = "center";
  let name = String(it.name || ""); while (x.measureText(name).width > W - 70 && name.length > 4) name = name.slice(0, -2);
  if (name !== String(it.name || "")) name = name.trim() + "…";
  x.fillText(name, W / 2, H - 62);
  x.fillStyle = "#9a8676"; x.font = "700 21px Manrope, system-ui, sans-serif"; x.fillText(String(it._label || "").toUpperCase(), W / 2, H - 28);
  x.strokeStyle = "rgba(255,255,255,.9)"; x.lineWidth = 4; rounded(x, W, H, 54); x.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
function cutTexture(img) {
  const t = new THREE.Texture(img); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true; return t;
}
function shadowTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 128; const x = c.getContext("2d");
  const g = x.createRadialGradient(64, 64, 4, 64, 64, 64); g.addColorStop(0, "rgba(0,0,0,.5)"); g.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/* where each kind of piece floats: like a person standing, top to bottom */
const SLOTS = {
  hat:   { y: 2.18, s: 0.36, z: 0.1, x: 0.55 },
  main:  { y: 1.6, s: 0.8, z: 0.0 },
  tall:  { y: 1.08, s: 1.12, z: 0.0 },
  long:  { y: 0.5, s: 0.8, z: 0.08 },
  inner: { y: 1.45, s: 0.56, z: -0.35, x: -0.78 },
  scarf: { y: 1.95, s: 0.4, z: 0.05, x: -0.7 },
  bottom:{ y: 0.52, s: 0.74, z: 0.08 },
  shoes: { y: -0.32, s: 0.46, z: 0.25 },
  socks: { y: -0.22, s: 0.34, z: -0.15, x: -0.62 },
  acc:   { y: 0.75, s: 0.36, z: 0.15, x: 0.75 },
};
function layout(items) {
  const by = c => items.filter(i => i.category === c);
  const outer = by("outerwear")[0], eastern = items.find(i => i.category === "eastern" && !/waistcoat/i.test(i.subtype || "")), formal = by("formal")[0];
  const top = items.find(i => i.category === "top" || i.category === "sports");
  const vest = items.find(i => /waistcoat/i.test(i.subtype || ""));
  const out = [];
  const bottom = by("bottom")[0];
  if (eastern && !bottom) {
    // shalwar kameez: one long piece. With a jacket, the jacket sits on top and the kameez below it; alone, it fills the body
    if (outer) { out.push([outer, "main"]); out.push([eastern, "long"]); }
    else out.push([eastern, "tall"]);
    if (vest) out.push([vest, "inner"]);
  } else {
    const main = outer || eastern || formal || top;
    if (main) out.push([main, "main"]);
    const inner = [top, eastern, formal, vest].find(i => i && i !== main);
    if (inner) out.push([inner, "inner"]);
    if (bottom) out.push([bottom, "bottom"]);
  }
  const shoes = by("shoes")[0]; if (shoes) out.push([shoes, "shoes"]);
  const socks = by("socks")[0]; if (socks) out.push([socks, "socks"]);
  const scarf = by("scarf")[0]; if (scarf) out.push([scarf, "scarf"]);
  const accs = by("accessory");
  const hat = accs.find(i => /cap|beanie|hat/i.test(i.subtype || "")); if (hat) out.push([hat, "hat"]);
  const other = accs.find(i => i !== hat); if (other) out.push([other, "acc"]);
  // a vest beside an eastern set when there is no top
  return out;
}

export function createStage(el) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0; renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer); scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50); camera.position.set(0.45, 0.95, 5.3);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.78, 0); controls.enableDamping = true; controls.dampingFactor = 0.06; controls.enablePan = false;
  controls.minDistance = 3.6; controls.maxDistance = 7.5; controls.minPolarAngle = 1.1; controls.maxPolarAngle = 1.75;
  controls.minAzimuthAngle = -0.85; controls.maxAzimuthAngle = 0.85; controls.update();
  let userT = 0, touching = false;
  controls.addEventListener("start", () => { touching = true; }); controls.addEventListener("end", () => { touching = false; userT = performance.now(); });

  scene.add(new THREE.HemisphereLight(0xfff1e0, 0x1a1414, 1.0));
  const key = new THREE.DirectionalLight(0xffd9a8, 1.6); key.position.set(2, 3.5, 3); scene.add(key);
  const rim = new THREE.DirectionalLight(0x8fb4ff, 1.2); rim.position.set(-3, 2, -2); scene.add(rim);

  // floor: glow, rings, dust
  const glowC = document.createElement("canvas"); glowC.width = glowC.height = 256; { const x = glowC.getContext("2d"); const g = x.createRadialGradient(128, 128, 10, 128, 128, 128); g.addColorStop(0, "rgba(255,190,120,.6)"); g.addColorStop(.45, "rgba(224,122,79,.2)"); g.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = g; x.fillRect(0, 0, 256, 256); }
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.4), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(glowC), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.rotation.x = -Math.PI / 2; glow.position.y = -0.78; scene.add(glow);
  const rings = [];
  for (let i = 0; i < 3; i++) { const r = new THREE.Mesh(new THREE.RingGeometry(0.9 + i * 0.25, 0.906 + i * 0.25, 96), new THREE.MeshBasicMaterial({ color: i === 1 ? 0x8fb4ff : 0xf3c77b, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
    r.rotation.x = -Math.PI / 2; r.position.y = -0.77; scene.add(r); rings.push(r); }
  const N = 110, dustG = new THREE.BufferGeometry(), pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { const a = Math.random() * Math.PI * 2, rr = 0.5 + Math.random() * 2.2; pos[i * 3] = Math.cos(a) * rr; pos[i * 3 + 1] = -0.75 + Math.random() * 3.3; pos[i * 3 + 2] = Math.sin(a) * rr - 0.5; }
  dustG.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const dust = new THREE.Points(dustG, new THREE.PointsMaterial({ color: 0xffd7a0, size: 0.014, transparent: true, opacity: 0.55, depthWrite: false })); scene.add(dust);

  const root = new THREE.Group(); scene.add(root);
  const shTex = shadowTexture();
  let cards = [], token = 0, onPick = null;

  function clear() { cards.forEach(c => { root.remove(c.g); c.g.traverse(o => { o.geometry?.dispose?.(); if (o.material) { o.material.map?.dispose?.(); o.material.dispose?.(); } }); }); cards = []; }

  async function setOutfit(items) {
    const my = ++token;
    const plan = layout(items || []);
    const built = await Promise.all(plan.map(async ([it, slot], i) => {
      const [img] = await Promise.all([loadImage(it._url)]);
      const cut = !!(img && it._cut);
      const S = SLOTS[slot], w = 1.0 * S.s, h = 1.25 * S.s;
      const g = new THREE.Group();
      const card = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshPhysicalMaterial({ map: cardTexture(img, it, cut), transparent: true, roughness: 0.25, clearcoat: 0.6, side: THREE.DoubleSide }));
      g.add(card);
      const edge = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.04, h * 1.04), new THREE.MeshBasicMaterial({ color: 0xf3c77b, transparent: true, opacity: 0.0, depthWrite: false }));
      edge.position.z = -0.004; g.add(edge);
      if (cut) {
        const a = img.width / img.height, bw = w * 0.92, bh = h * 0.78; let pw = bw, ph = bw / a; if (ph > bh) { ph = bh; pw = bh * a; }
        const pop = new THREE.Mesh(new THREE.PlaneGeometry(pw * 1.12, ph * 1.12), new THREE.MeshStandardMaterial({ map: cutTexture(img), transparent: true, alphaTest: 0.04, roughness: 0.7, side: THREE.DoubleSide }));
        pop.position.set(0, h * 0.07, 0.09); g.add(pop);
        const ps = new THREE.Mesh(new THREE.PlaneGeometry(pw * 1.05, ph * 1.05), new THREE.MeshBasicMaterial({ map: new THREE.Texture(img), color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }));
        ps.material.map.needsUpdate = true; ps.position.set(0.025, h * 0.05, 0.03); g.add(ps);
      }
      const sh = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.1, w * 0.35), new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false, opacity: 0.0 }));
      sh.rotation.x = -Math.PI / 2; sh.position.set(S.x || 0, -0.765, S.z || 0); root.add(sh);
      g.position.set(S.x || 0, S.y, S.z || 0);
      g.userData = { it, base: g.position.clone(), phase: i * 0.9, t0: performance.now() + i * 110, shadow: sh, edge };
      g.scale.setScalar(0.001);
      return { g, it, card, sh };
    }));
    if (my !== token) { built.forEach(b => { b.g.traverse(o => { o.geometry?.dispose?.(); o.material?.dispose?.(); }); root.remove(b.sh); }); return; }
    cards.forEach(c => root.remove(c.sh)); clear();
    cards = built; cards.forEach(c => root.add(c.g));
    spin = 1;
  }

  // tap a card
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2(); let down = null;
  renderer.domElement.addEventListener("pointerdown", e => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener("pointerup", e => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 8) return; down = null;
    const r = renderer.domElement.getBoundingClientRect(); ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera); const hit = ray.intersectObjects(cards.map(c => c.g), true)[0];
    if (hit) { let o = hit.object; while (o && !o.userData.it) o = o.parent; if (o && onPick) { o.userData.pulse = performance.now(); onPick(o.userData.it); } }
  });
  let hover = null;
  renderer.domElement.addEventListener("pointermove", e => {
    if (e.pointerType !== "mouse") return;
    const r = renderer.domElement.getBoundingClientRect(); ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera); const hit = ray.intersectObjects(cards.map(c => c.g), true)[0];
    let o = hit?.object; while (o && !o.userData.it) o = o.parent; hover = o || null; renderer.domElement.style.cursor = hover ? "pointer" : "grab";
  });

  let spin = 0;
  const clock = new THREE.Clock(), back = x => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
  let raf = 0, alive = true, visible = true;
  function resize() { const w = el.clientWidth || 300, h = el.clientHeight || 400; renderer.setSize(w, h, false); renderer.domElement.style.width = w + "px"; renderer.domElement.style.height = h + "px"; camera.aspect = w / h; camera.fov = w / h < 0.75 ? 36 : 30; camera.updateProjectionMatrix(); }
  const ro = new ResizeObserver(resize); ro.observe(el); resize();
  const io = new IntersectionObserver(e => { visible = e[0].isIntersecting; }); io.observe(el);
  function loop() {
    if (!alive) return; raf = requestAnimationFrame(loop); if (!visible) return;
    const t = clock.getElapsedTime(), now = performance.now();
    // idle: the whole stack sways gently until you drag it
    if (!touching && now - userT > 3500) root.rotation.y += (Math.sin(t * 0.35) * 0.35 - root.rotation.y) * 0.02;
    if (spin > 0) { spin = Math.max(0, spin - 0.014); }
    cards.forEach(c => {
      const u = c.g.userData, k = Math.min(1, Math.max(0, (now - u.t0) / 650)), e = back(k);
      c.g.scale.setScalar(Math.max(0.001, e) * (u.pulse && now - u.pulse < 300 ? 1 + Math.sin((now - u.pulse) / 300 * Math.PI) * 0.08 : 1) * (hover === c.g ? 1.05 : 1));
      c.g.position.y = u.base.y + Math.sin(t * 1.1 + u.phase) * 0.035 + (1 - k) * 0.6;
      c.g.rotation.y = Math.sin(t * 0.6 + u.phase) * 0.08 - root.rotation.y * 0.35;
      c.g.rotation.x = Math.sin(t * 0.8 + u.phase) * 0.03;
      c.sh.material.opacity = 0.55 * k * (1 - (c.g.position.y + 0.78) / 3.6);
      u.edge.material.opacity = hover === c.g ? 0.55 : 0.0;
    });
    rings.forEach((r, i) => { const k = (t * 0.22 + i / 3) % 1; r.scale.setScalar(0.75 + k * 0.6); r.material.opacity = (1 - k) * 0.35; });
    glow.material.opacity = 0.85 + Math.sin(t * 1.3) * 0.15;
    dust.rotation.y = t * 0.025; const pa = dust.geometry.attributes.position; for (let i = 0; i < N; i++) { let y = pa.array[i * 3 + 1] + 0.0016; if (y > 2.6) y = -0.75; pa.array[i * 3 + 1] = y; } pa.needsUpdate = true;
    controls.update(); renderer.render(scene, camera);
  }
  loop();
  return {
    setOutfit, onPick(f) { onPick = f; },
    dispose() { alive = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); controls.dispose(); clear(); renderer.dispose(); pmrem.dispose(); el.innerHTML = ""; },
  };
}
