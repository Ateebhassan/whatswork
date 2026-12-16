// WhatsWear 3D stage: a mannequin with your skin tone, hair and build, wearing your real clothes.
// Clothes are shells over the body, textured with fabric cut from your own photos.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const COLORS = { black:"#1b1b1d", white:"#f2f1ee", "off white":"#ece6da", cream:"#efe4cc", ivory:"#f3ecd9", beige:"#d8c3a0", khaki:"#b9a57a", tan:"#c49a6c", camel:"#c19a6b",
  brown:"#6b4630", "dark brown":"#4a3020", maroon:"#6e1f2a", burgundy:"#6a1f2d", red:"#c0392b", pink:"#e59bb0", orange:"#e07a3c", yellow:"#e8c547", mustard:"#c9a43a",
  green:"#3f7a4f", "light green":"#8fbf8a", olive:"#6b6b3a", "olive green":"#6b6b3a", teal:"#1f7a7a", "light blue":"#9cc3e6", blue:"#2f5fa8", "dark blue":"#203a66", navy:"#1f2a44", "navy blue":"#1f2a44",
  denim:"#3c5a80", indigo:"#2c3e6b", purple:"#6b4a8a", grey:"#8b8d91", gray:"#8b8d91", "light grey":"#c3c5c8", "dark grey":"#4a4c50", charcoal:"#3a3c40", silver:"#c0c4c8", gold:"#c9a24a" };
export const colorOf = name => { const n = String(name||"").toLowerCase().trim(); if (COLORS[n]) return COLORS[n]; for (const k of Object.keys(COLORS)) if (n.includes(k)) return COLORS[k]; return "#8b8d91"; };
export const SKINS = [["Fair","#f1cfb0"],["Light wheat","#e0b48e"],["Wheat","#c9956b"],["Tan","#b07c55"],["Brown","#8d5a3b"],["Deep","#5f3a26"]];
export const HAIRCOLS = [["Black","#141211"],["Dark brown","#2e1f16"],["Brown","#5a3a24"],["Grey","#8a8784"]];
export const HAIRS = [["fade","Fade"],["short","Short"],["sidepart","Side part"],["textured","Textured top"],["curly","Curly"],["buzz","Buzz cut"]];
export const BEARDS = [["none","Clean"],["stubble","Stubble"],["short","Short beard"],["full","Full beard"]];
export const BUILDS = [["slim","Slim"],["average","Average"],["athletic","Athletic"],["broad","Broad"]];

const texCache = new Map();
function fabricTexture(url, repeat = 2) {
  if (!url) return Promise.resolve(null);
  const key = url + "|" + repeat;
  if (texCache.has(key)) return texCache.get(key);
  const p = new Promise(res => {
    const img = new Image(); img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d");
        const s = Math.min(img.width, img.height) * 0.34;
        x.drawImage(img, img.width/2 - s/2, img.height/2 - s/2, s, s, 0, 0, 256, 256);
        const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping; t.repeat.set(repeat, repeat); t.anisotropy = 4;
        res(t);
      } catch { res(null); }
    };
    img.onerror = () => res(null);
    img.src = url;
  });
  texCache.set(key, p); return p;
}

/* tapered capsule along -Y from the origin */
function limbGeo(len, rTop, rBot, seg = 20) {
  const pts = [], n = 8;
  for (let i = 0; i <= n; i++) { const a = Math.PI/2 * (1 - i/n); pts.push(new THREE.Vector2(Math.cos(a) * rTop + 0.0001, Math.sin(a) * rTop)); }
  for (let i = 0; i <= n; i++) { const a = -Math.PI/2 * (i/n); pts.push(new THREE.Vector2(Math.cos(a) * rBot + 0.0001, -len + Math.sin(a) * rBot)); }
  return new THREE.LatheGeometry(pts, seg);
}
/* open tube shell along -Y (sleeves, trouser legs) */
function tubeGeo(len, rTop, rBot, seg = 22) {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, seg, 1, true); g.translate(0, -len/2, 0); return g;
}
function lathe(profile, seg = 36) { return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg); }

const BODY = { slim:[0.92,0.92], average:[1,1], athletic:[1.08,1.02], broad:[1.16,1.1] };
const TORSO = [[0.0,0.90],[0.150,0.92],[0.168,0.98],[0.160,1.06],[0.150,1.14],[0.158,1.24],[0.180,1.34],[0.192,1.42],[0.150,1.48],[0.060,1.52],[0.0,1.525]];

export function createStage(el, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05; renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer); scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50); camera.position.set(0.3, 1.15, opts.compact ? 4.1 : 4.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.95, 0); controls.enableDamping = true; controls.enablePan = false; controls.minDistance = 2.2; controls.maxDistance = 6.5;
  controls.minPolarAngle = 0.9; controls.maxPolarAngle = 1.75; controls.autoRotate = true; controls.autoRotateSpeed = 1.1; controls.update();
  let idleT = 0; controls.addEventListener("start", () => { controls.autoRotate = false; clearTimeout(idleT); });
  controls.addEventListener("end", () => { idleT = setTimeout(() => controls.autoRotate = true, 4000); });

  scene.add(new THREE.HemisphereLight(0xfff1e0, 0x1a1414, 0.55));
  const key = new THREE.DirectionalLight(0xffd9a8, 2.2); key.position.set(2, 3.5, 2.5); scene.add(key);
  const rim = new THREE.DirectionalLight(0x8fb4ff, 1.6); rim.position.set(-2.5, 2.2, -2.5); scene.add(rim);
  const fill = new THREE.PointLight(0xff8a5c, 1.2, 6); fill.position.set(-1.5, 0.6, 2); scene.add(fill);

  // floor: glow disc, rings and a soft contact shadow
  const floor = new THREE.Group(); scene.add(floor);
  const glowC = document.createElement("canvas"); glowC.width = glowC.height = 256; { const x = glowC.getContext("2d"); const g = x.createRadialGradient(128,128,10,128,128,128); g.addColorStop(0,"rgba(255,190,120,.55)"); g.addColorStop(.45,"rgba(224,122,79,.18)"); g.addColorStop(1,"rgba(0,0,0,0)"); x.fillStyle = g; x.fillRect(0,0,256,256); }
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(glowC), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.rotation.x = -Math.PI/2; glow.position.y = 0.001; floor.add(glow);
  const shC = document.createElement("canvas"); shC.width = shC.height = 128; { const x = shC.getContext("2d"); const g = x.createRadialGradient(64,64,4,64,64,64); g.addColorStop(0,"rgba(0,0,0,.55)"); g.addColorStop(1,"rgba(0,0,0,0)"); x.fillStyle = g; x.fillRect(0,0,128,128); }
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.55), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shC), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI/2; shadow.position.y = 0.003; floor.add(shadow);
  const rings = [];
  for (let i = 0; i < 3; i++) { const r = new THREE.Mesh(new THREE.RingGeometry(0.7 + i*0.22, 0.705 + i*0.22, 96), new THREE.MeshBasicMaterial({ color: i===1?0x8fb4ff:0xf3c77b, transparent: true, opacity: 0.35 - i*0.08, side: THREE.DoubleSide }));
    r.rotation.x = -Math.PI/2; r.position.y = 0.002; floor.add(r); rings.push(r); }
  // floating dust
  const dustG = new THREE.BufferGeometry(), N = 90, pos = new Float32Array(N*3);
  for (let i = 0; i < N; i++) { const a = Math.random()*Math.PI*2, rr = 0.6 + Math.random()*1.4; pos[i*3] = Math.cos(a)*rr; pos[i*3+1] = Math.random()*2.2; pos[i*3+2] = Math.sin(a)*rr; }
  dustG.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const dust = new THREE.Points(dustG, new THREE.PointsMaterial({ color: 0xffd7a0, size: 0.012, transparent: true, opacity: 0.6, depthWrite: false })); scene.add(dust);

  const root = new THREE.Group(); scene.add(root);
  let body = null, clothes = null, cur = { items: [], avatar: {} }, spin = 0;
  const pending = new Set();

  function skinMat(c) { return new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, sheen: 0.4, sheenColor: new THREE.Color(0xffcfb0), clearcoat: 0.05 }); }

  function buildBody(av) {
    const g = new THREE.Group();
    const [bw, bh] = BODY[av.build] || BODY.average;
    const skin = skinMat(av.skin || SKINS[2][1]);
    const torso = new THREE.Mesh(lathe(TORSO), skin); torso.scale.set(bw, 1, 0.62*bw); g.add(torso);
    const neck = new THREE.Mesh(limbGeo(0.1, 0.048, 0.052), skin); neck.position.y = 1.6; g.add(neck);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.108, 40, 32), skin); head.scale.set(0.9, 1.12, 0.98); head.position.y = 1.69; g.add(head);
    const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.085, 32, 24), skin); jaw.scale.set(0.95, 0.8, 1); jaw.position.set(0, 1.62, 0.012); g.add(jaw);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.018, 16, 12), skin); nose.scale.set(0.9, 1.3, 1.1); nose.position.set(0, 1.675, 0.103); g.add(nose);
    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.022, 16, 12), skin); ear.scale.set(0.5, 1, 0.8); ear.position.set(0.097*s, 1.685, -0.005); g.add(ear);
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.011, 12, 10), new THREE.MeshStandardMaterial({ color: 0x1a1410, roughness: 0.2 })); eye.position.set(0.036*s, 1.705, 0.092); g.add(eye);
      const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.005, 0.03, 4, 8), new THREE.MeshStandardMaterial({ color: av.hairColor || HAIRCOLS[0][1], roughness: 0.9 }));
      brow.rotation.z = Math.PI/2 + 0.12*s; brow.position.set(0.037*s, 1.728, 0.094); g.add(brow);
    }
    const arms = [], legs = [];
    for (const s of [-1, 1]) {
      const sh = new THREE.Mesh(new THREE.SphereGeometry(0.062*bw, 24, 18), skin); sh.position.set(0.19*bw*s, 1.425, 0); g.add(sh);
      const arm = new THREE.Group(); arm.position.set(0.205*bw*s, 1.43, 0); arm.rotation.z = 0.13*s; g.add(arm);
      const up = new THREE.Mesh(limbGeo(0.28, 0.05*bw, 0.04*bw), skin); arm.add(up);
      const fore = new THREE.Group(); fore.position.y = -0.29; fore.rotation.x = -0.08; arm.add(fore);
      fore.add(new THREE.Mesh(limbGeo(0.25, 0.04*bw, 0.031), skin));
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.04, 20, 16), skin); hand.scale.set(0.7, 1.35, 1); hand.position.y = -0.3; fore.add(hand);
      arms.push({ arm, fore, s });
      const leg = new THREE.Group(); leg.position.set(0.085*bw*s, 0.93, 0); g.add(leg);
      leg.add(new THREE.Mesh(limbGeo(0.42, 0.078*bw, 0.055), skin));
      const shin = new THREE.Group(); shin.position.y = -0.43; leg.add(shin);
      shin.add(new THREE.Mesh(limbGeo(0.40, 0.055, 0.04), skin));
      const foot = new THREE.Mesh(new THREE.CapsuleGeometry(0.035, 0.12, 6, 14), skin); foot.rotation.x = Math.PI/2; foot.position.set(0, -0.44, 0.045); shin.add(foot);
      legs.push({ leg, shin, s });
    }
    // hair
    const hc = av.hairColor || HAIRCOLS[0][1], hairM = new THREE.MeshStandardMaterial({ color: hc, roughness: 0.75, metalness: 0.05 });
    const hs = av.hair || "fade", hair = new THREE.Group(); hair.position.y = 1.69; g.add(hair);
    const cap = (r, thetaLen, sy = 1.12, sz = 0.98, y = 0, sx = 0.92) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 40, 24, 0, Math.PI*2, 0, thetaLen), hairM); m.scale.set(sx, sy, sz); m.position.y = y; m.rotation.x = -0.25; hair.add(m); return m; };
    if (hs === "buzz") cap(0.111, 1.45, 1.12, 0.98, 0.004);
    else if (hs === "fade") { cap(0.113, 1.25, 1.12, 0.98, 0.006); const top = cap(0.112, 0.75, 1.25, 1.02, 0.012, 0.9); top.position.z = 0.008; }
    else if (hs === "short") cap(0.116, 1.45, 1.16, 1.0, 0.008, 0.94);
    else if (hs === "sidepart") { cap(0.117, 1.4, 1.17, 1.0, 0.008, 0.95); const sw = new THREE.Mesh(new THREE.SphereGeometry(0.07, 24, 16), hairM); sw.scale.set(1.25, 0.55, 1.1); sw.position.set(0.015, 0.105, 0.04); sw.rotation.z = -0.25; hair.add(sw); }
    else if (hs === "textured") { cap(0.114, 1.3, 1.13, 0.99, 0.006, 0.93); for (let i = 0; i < 26; i++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.02 + Math.random()*0.01, 10, 8), hairM); const a = Math.random()*Math.PI*2, r = Math.random()*0.06; b.position.set(Math.cos(a)*r, 0.115 + Math.random()*0.02, Math.sin(a)*r*0.9 + 0.01); hair.add(b); } }
    else if (hs === "curly") { cap(0.116, 1.4, 1.15, 1.0, 0.008, 0.94); for (let i = 0; i < 60; i++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), hairM); const th = Math.random()*1.2, ph = Math.random()*Math.PI*2; b.position.set(Math.sin(th)*Math.cos(ph)*0.11, Math.cos(th)*0.125 + 0.005, Math.sin(th)*Math.sin(ph)*0.11 - 0.01); if (b.position.z > 0.07 && b.position.y < 0.08) continue; hair.add(b); } }
    const bd = av.beard || "short";
    if (bd !== "none") {
      const bm = bd === "stubble" ? new THREE.MeshStandardMaterial({ color: hc, roughness: 1, transparent: true, opacity: 0.45 }) : hairM;
      const beard = new THREE.Mesh(new THREE.SphereGeometry(bd === "full" ? 0.09 : 0.087, 36, 24, -Math.PI*0.02, Math.PI*1.04, Math.PI*0.55, Math.PI*0.4), bm);
      beard.scale.set(0.97, bd === "full" ? 0.95 : 0.82, 1.06); beard.position.set(0, 1.625, 0.016); g.add(beard);
      const mo = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.03, 4, 8), bm); mo.rotation.z = Math.PI/2; mo.position.set(0, 1.645, 0.098); g.add(mo);
    }
    g.userData = { arms, legs, torso, bw };
    return g;
  }

  async function matFor(it, { rough = 0.85, repeat = 2, sheen = 0.5 } = {}) {
    const base = colorOf((it.colors || [])[0]);
    const m = new THREE.MeshPhysicalMaterial({ color: base, roughness: rough, sheen, sheenRoughness: 0.8, sheenColor: new THREE.Color(base), side: THREE.DoubleSide });
    const t = await fabricTexture(it._url, repeat);
    if (t) { m.map = t; m.color.set(0xffffff); m.needsUpdate = true; }
    return m;
  }
  const sub = it => (String(it.subtype || "") + " " + String(it.name || "")).toLowerCase();

  async function dress(items) {
    const g = new THREE.Group(), u = body.userData, bw = u.bw;
    const parts = [];
    const add = (mesh, parent = g) => { parent.add(mesh); parts.push(mesh); return mesh; };
    const arms = u.arms, legs = u.legs;
    const has = c => items.find(i => i.category === c);
    const eastern = items.find(i => i.category === "eastern" && !/waistcoat/.test(sub(i)));
    const formal = items.find(i => i.category === "formal" && !/waistcoat/.test(sub(i)));
    const top = items.find(i => i.category === "top" || i.category === "sports");
    const outer = has("outerwear"), bottom = has("bottom"), shoes = has("shoes"), scarf = has("scarf"), socks = has("socks");
    const vest = items.find(i => /waistcoat/.test(sub(i)));
    const hat = items.find(i => i.category === "accessory" && /cap|beanie|hat/.test(sub(i)));
    const watch = items.find(i => i.category === "accessory" && /watch/.test(sub(i)));
    const armShell = async (it, k, long, extraR = 0) => {
      const m = await matFor(it);
      for (const a of arms) {
        add(new THREE.Mesh(tubeGeo(long ? 0.33 : 0.15, (0.062 + extraR)*bw, (long ? 0.052 : 0.056) * bw + extraR), m), a.arm).position.y = 0.02;
        if (long) { add(new THREE.Mesh(tubeGeo(0.27, (0.052 + extraR*0.8)*bw, 0.042 + extraR*0.6), m), a.fore).position.y = 0.03;
          const el = add(new THREE.Mesh(new THREE.SphereGeometry((0.051 + extraR*0.8)*bw, 16, 12), m), a.fore); el.position.y = 0.0; }
      }
    };
    const torsoShell = async (it, k, bottomY, flare = 0, extra = 1) => {
      const m = await matFor(it);
      const prof = [[0.0, 1.53], [0.07*k, 1.525], [0.16*k, 1.49], [0.2*k, 1.425], [0.188*k, 1.34], [0.167*k, 1.24], [0.16*k, 1.14], [0.172*k, 1.04], [0.18*k, 0.96]];
      if (bottomY < 0.9) prof.push([0.185*k + flare*0.4, 0.86], [0.19*k + flare*0.7, 0.72], [0.2*k + flare, bottomY]); else prof.push([0.178*k, bottomY]);
      const mesh = add(new THREE.Mesh(lathe(prof.reverse().map(([r, y]) => [r, y])), m)); mesh.scale.set(bw * extra, 1, 0.66 * bw * extra);
      for (const s of [-1, 1]) { const sh = add(new THREE.Mesh(new THREE.SphereGeometry(0.068*bw*k, 20, 14), m)); sh.position.set(0.195*bw*s, 1.42, 0); sh.scale.set(1, 0.95, 1); }
      return m;
    };
    const legShell = async (it, wide, toY = 0.06) => {
      const m = await matFor(it, { repeat: 2.5 });
      const pel = add(new THREE.Mesh(lathe([[0.0, 0.84], [0.16, 0.84], [0.172, 0.9], [0.168, 0.98], [0.16, 1.02], [0.0, 1.02]]), m)); pel.scale.set(bw*1.02, 1, 0.68*bw*1.02);
      for (const l of legs) {
        add(new THREE.Mesh(tubeGeo(0.45, (0.088 + wide)*bw, 0.064 + wide*0.8), m), l.leg).position.y = 0.02;
        add(new THREE.Mesh(tubeGeo(0.4 - (toY - 0.06), 0.064 + wide*0.8, 0.05 + wide*0.7), m), l.shin).position.y = 0.0;
      }
      return m;
    };
    // bottoms
    if (eastern) { await legShell(eastern, 0.03); }
    else if (formal && /suit/.test(sub(formal))) await legShell(formal, 0.004);
    else if (bottom) await legShell(bottom, /baggy|wide|cargo|chino/.test(sub(bottom)) ? 0.01 : 0.0);
    // tops
    if (eastern) { await torsoShell(eastern, 1.05, 0.5, 0.06); await armShell(eastern, 1, true); const col = add(new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.06, 0.05, 24, 1, true), await matFor(eastern))); col.position.y = 1.555; }
    else if (top) {
      const long = !/t-shirt|tee|polo|tank|vest/.test(sub(top)) || /long/.test(sub(top));
      await torsoShell(top, 1.03, 0.9); await armShell(top, 1, long, 0.002);
      if (/turtle|mock|roll/.test(sub(top))) { const n = add(new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.064, /turtle|roll/.test(sub(top)) ? 0.09 : 0.05, 24, 1, true), await matFor(top))); n.position.y = /turtle|roll/.test(sub(top)) ? 1.575 : 1.555; }
      else if (/shirt/.test(sub(top)) && !/sweat|t-shirt/.test(sub(top))) { const c = add(new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.05, 24, 1, true), await matFor(top))); c.position.y = 1.55; c.rotation.x = Math.PI; }
    }
    if (formal) {
      const fm = await torsoShell(formal, 1.09, 0.8, 0.0); await armShell(formal, 1, true, 0.006);
      const shirt = add(new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.2), new THREE.MeshStandardMaterial({ color: top ? colorOf(top.colors?.[0]) : 0xf2f1ee, roughness: 0.6 })));
      shirt.position.set(0, 1.42, 0.128*bw); shirt.rotation.x = -0.12;
      const tie = add(new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.17, 4), new THREE.MeshStandardMaterial({ color: 0x23324f, roughness: 0.4 }))); tie.position.set(0, 1.41, 0.132*bw); tie.rotation.set(-0.12, Math.PI/4, Math.PI);
    }
    if (vest) { const m = await matFor(vest, { rough: 0.6 }); const v = add(new THREE.Mesh(lathe([[0.0, 0.92], [0.18, 0.92], [0.17, 1.04], [0.162, 1.16], [0.17, 1.28], [0.185, 1.4], [0.12, 1.47], [0.0, 1.47]]), m)); v.scale.set(bw*1.1, 1, 0.66*bw*1.1); }
    if (outer) {
      const hood = /hood/.test(sub(outer));
      const m = await torsoShell(outer, 1.12, 0.86, 0.0, 1.0); await armShell(outer, 1, true, 0.012);
      const zip = add(new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.56, 0.006), new THREE.MeshStandardMaterial({ color: 0x2a2a2a, metalness: 0.8, roughness: 0.3 }))); zip.position.set(0, 1.17, 0.124*bw*1.06);
      for (const y of [0.9]) { const rib = add(new THREE.Mesh(new THREE.TorusGeometry(0.19*bw, 0.012, 8, 40), m)); rib.position.y = y; rib.rotation.x = Math.PI/2; rib.scale.set(1, 0.68, 1); }
      if (hood) { const h = add(new THREE.Mesh(new THREE.SphereGeometry(0.12, 24, 16, 0, Math.PI*2, 0, Math.PI*0.6), m)); h.position.set(0, 1.5, -0.08); h.rotation.x = -1.9; h.scale.set(1.1, 0.7, 1); }
      else { const col = add(new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.018, 10, 30), m)); col.position.y = 1.535; col.rotation.x = Math.PI/2; }
    }
    if (scarf) { const m = await matFor(scarf, { repeat: 1.5 }); const t = add(new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.032, 14, 34), m)); t.position.y = 1.545; t.rotation.x = Math.PI/2 - 0.15;
      const tail = add(new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.32, 0.02), m)); tail.position.set(0.05, 1.37, 0.14*bw); tail.rotation.z = 0.08; }
    if (hat) { const m = await matFor(hat, { repeat: 1.5 }); const b = add(new THREE.Mesh(new THREE.SphereGeometry(0.122, 32, 20, 0, Math.PI*2, 0, Math.PI*0.52), m)); b.position.y = 1.705; b.scale.set(0.94, 1.18, 1.02); b.rotation.x = -0.18;
      const cuff = add(new THREE.Mesh(new THREE.TorusGeometry(0.112, 0.018, 10, 40), m)); cuff.position.set(0, 1.735, -0.008); cuff.rotation.x = Math.PI/2 - 0.18; cuff.scale.set(0.95, 1, 1); }
    if (watch) { const w = add(new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.008, 8, 24), new THREE.MeshStandardMaterial({ color: colorOf(watch.colors?.[0] || "silver"), metalness: 0.9, roughness: 0.25 })), arms[0].fore); w.position.y = -0.22; w.rotation.x = Math.PI/2; }
    if (socks && shoes && !/chappal|sandal|slide/.test(sub(shoes))) { const m = await matFor(socks); for (const l of legs) add(new THREE.Mesh(tubeGeo(0.1, 0.045, 0.042), m), l.shin).position.y = -0.3; }
    if (shoes) {
      const t = sub(shoes), m = await matFor(shoes, { rough: /leather|oxford|formal|loafer/.test(t) ? 0.35 : 0.75, repeat: 1, sheen: 0.2 });
      const soleM = new THREE.MeshStandardMaterial({ color: /chappal|leather|oxford|loafer/.test(t) ? 0x2b1d14 : 0xf4f2ee, roughness: 0.6 });
      for (const l of legs) {
        const grp = new THREE.Group(); grp.position.set(0, -0.44, 0.045); l.shin.add(grp); parts.push(grp);
        if (/chappal|sandal|slide|kolhapuri|peshawari/.test(t)) {
          const sole = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.022, 0.27), soleM); sole.position.y = -0.03; grp.add(sole);
          for (const z of [0.07, -0.01]) { const st = new THREE.Mesh(new THREE.TorusGeometry(0.046, 0.012, 8, 20, Math.PI), m); st.position.set(0, -0.02, z); st.scale.set(1.05, 0.8, 1); grp.add(st); }
        } else {
          const chunky = /chunky|trainer|sneaker/.test(t) ? 1.1 : 1;
          const up = new THREE.Mesh(new THREE.CapsuleGeometry(0.047*chunky, 0.15, 8, 16), m); up.rotation.x = Math.PI/2; up.scale.set(1.05, 1, 0.82); up.position.y = 0.0; grp.add(up);
          const sole = new THREE.Mesh(new THREE.BoxGeometry(0.1*chunky, 0.028*chunky, 0.27), soleM); sole.position.y = -0.036; grp.add(sole);
        }
      }
    }
    return { g, parts };
  }

  async function setOutfit(items, avatar) {
    const token = Symbol(); pending.add(token); setOutfit.last = token;
    const avKey = JSON.stringify(avatar || {});
    if (!body || body.userData.key !== avKey) { if (body) root.remove(body); clothes = null; body = buildBody(avatar || {}); body.userData.key = avKey; root.add(body); }
    const d = await dress(items || []);
    if (setOutfit.last !== token) return;
    if (clothes) { clothes.parts.forEach(p => p.parent && p.parent.remove(p)); clothes.g.parent && clothes.g.parent.remove(clothes.g); }
    clothes = d; body.add(d.g);
    // entrance: each piece pops in, staggered
    d.parts.forEach((p, i) => { p.userData.t0 = performance.now() + i * 35; p.userData.s = p.scale.clone(); p.scale.multiplyScalar(0.001); });
    spin = 1;
    cur = { items, avatar };
  }

  const clock = new THREE.Clock();
  let raf = 0, alive = true, visible = true;
  function resize() { const w = el.clientWidth || 300, h = el.clientHeight || 400; renderer.setSize(w, h, false); renderer.domElement.style.width = w + "px"; renderer.domElement.style.height = h + "px"; camera.aspect = w / h; camera.updateProjectionMatrix(); }
  const ro = new ResizeObserver(resize); ro.observe(el); resize();
  const io = new IntersectionObserver(e => { visible = e[0].isIntersecting; }); io.observe(el);
  function loop() {
    if (!alive) return; raf = requestAnimationFrame(loop);
    if (!visible) return;
    const t = clock.getElapsedTime(), now = performance.now();
    if (body) {
      const u = body.userData; u.torso.scale.y = 1 + Math.sin(t * 1.6) * 0.004;
      u.arms.forEach(a => { a.arm.rotation.x = Math.sin(t * 0.9 + (a.s > 0 ? 1 : 0)) * 0.035; });
      body.rotation.y = Math.sin(t * 0.35) * 0.06;
      if (spin > 0) { spin = Math.max(0, spin - 0.016); root.rotation.y = (1 - easeOut(1 - spin)) * Math.PI * 2 * 0.25; root.position.y = Math.sin(spin * Math.PI) * 0.04; }
      if (clothes) clothes.parts.forEach(p => { if (p.userData.t0 != null) { const k = Math.min(1, Math.max(0, (now - p.userData.t0) / 420)); const e = back(k); p.scale.copy(p.userData.s).multiplyScalar(Math.max(0.001, e)); if (k >= 1) delete p.userData.t0; } });
    }
    rings.forEach((r, i) => { const k = (t * 0.25 + i / 3) % 1; r.scale.setScalar(0.75 + k * 0.6); r.material.opacity = (1 - k) * 0.4; });
    glow.material.opacity = 0.85 + Math.sin(t * 1.3) * 0.15;
    dust.rotation.y = t * 0.03; const pa = dust.geometry.attributes.position; for (let i = 0; i < N; i++) { let y = pa.array[i*3+1] + 0.0015; if (y > 2.3) y = 0; pa.array[i*3+1] = y; } pa.needsUpdate = true;
    controls.update(); renderer.render(scene, camera);
  }
  const easeOut = x => 1 - Math.pow(1 - x, 3);
  const back = x => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
  loop();
  return {
    setOutfit,
    dispose() { alive = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); controls.dispose(); renderer.dispose(); pmrem.dispose(); el.innerHTML = ""; },
    snapshot() { renderer.render(scene, camera); return renderer.domElement.toDataURL("image/png"); },
  };
}
