// 3D-Hausmodell: Geschossplatten mit den echten Grundrissen, gläserne Außenwände,
// alle Aufnahmestandorte als Punkte. Animationen: Aufbau, Explosionsansicht, Kameraflüge.
import * as THREE from 'three';
import { OrbitControls } from './vendor/three/addons/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from './vendor/three/addons/CSS2DRenderer.js';

// Gebäudeumriss (Außenkante) in Prozent des Planausschnitts, aus dem EG-Grundriss abgenommen
const UMRISS = [[2.8, 27.5], [34, 29.5], [42, 3], [95, 19.5], [95, 89.5], [58.5, 89.5], [58.5, 97], [35.5, 97], [35.5, 89.5], [2.8, 89.5]];
const PLAN_B = 1920 / 137;      // Breite des Planausschnitts in m (137 px je m)
const PLAN_T = 2797 / 137;      // Tiefe in m
const EBENE = { eg: 0, og1: 2.90, og2: 5.80, dg: 8.88 };   // Fertigfußboden laut Plan
const WAND = { eg: 2.5, og1: 2.5, og2: 2.5, dg: 2.0 };    // Wandhöhe im Modell
const SPREIZUNG = 4.2;          // zusätzlicher Abstand je Geschoss in der Explosionsansicht
const FARBEN = { hintergrund: 0xeef1f3, platte: 0xf6f7f8, kante: 0x1c2731, glas: 0xd9e4ee, boden: 0xe4e9ed, blau: 0x1f5fae };

const welt = (nx, ny) => new THREE.Vector2((nx - 0.5) * PLAN_B, (ny - 0.5) * PLAN_T);
const leicht = (t) => 1 - Math.pow(1 - t, 3);                       // ease-out
const weich = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2); // ease-in-out

// Polygon um d nach innen versetzen (Gehrung an den Ecken)
function versetze(punkte, d) {
  const n = punkte.length;
  const flaeche = punkte.reduce((s, p, i) => { const q = punkte[(i + 1) % n]; return s + p.x * q.y - q.x * p.y; }, 0);
  const richtung = flaeche > 0 ? 1 : -1;
  return punkte.map((p, i) => {
    const a = punkte[(i - 1 + n) % n], b = punkte[(i + 1) % n];
    const n1 = new THREE.Vector2(p.y - a.y, a.x - p.x).normalize().multiplyScalar(richtung);
    const n2 = new THREE.Vector2(b.y - p.y, p.x - b.x).normalize().multiplyScalar(richtung);
    const m = n1.clone().add(n2).normalize();
    const laenge = d / Math.max(0.35, m.dot(n1));
    return p.clone().add(m.multiplyScalar(-laenge));
  });
}

export class Hausmodell {
  constructor(host, { geschosse, standorte, farbeVon, beiAuswahl, waende = null }) {
    this.host = host;
    this.waende = waende;
    this.standorte = standorte;
    this.farbeVon = farbeVon;
    this.beiAuswahl = beiAuswahl;
    this.animationen = new Set();
    this.laeuft = false;
    this.fokus = 'alle';
    this.mobil = matchMedia('(pointer: coarse)').matches;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.mobil ? 1.75 : 2));
    this.renderer.setClearColor(FARBEN.hintergrund);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.append(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'modell-labels';
    host.append(this.labels.domElement);

    this.szene = new THREE.Scene();
    this.szene.fog = new THREE.Fog(FARBEN.hintergrund, 70, 160);
    this.kamera = new THREE.PerspectiveCamera(34, 1, 0.5, 400);
    this.kamera.position.set(46, 52, 62);

    this.steuerung = new OrbitControls(this.kamera, this.labels.domElement);
    this.steuerung.enableDamping = true;
    this.steuerung.dampingFactor = 0.08;
    this.steuerung.minDistance = 7;
    this.steuerung.maxDistance = 95;
    this.steuerung.maxPolarAngle = Math.PI * 0.48;
    this.steuerung.autoRotateSpeed = 0.55;
    this.steuerung.target.set(0, 9, 0);
    this.steuerung.addEventListener('start', () => { this.steuerung.autoRotate = false; });

    this.licht();
    this.gelaende();
    this.geschosse = {};
    for (const g of geschosse) this.geschoss(g);
    this.pins = new Map();
    for (const st of standorte) this.pin(st);

    new ResizeObserver(() => this.groesse()).observe(host);
    this.groesse();
  }

  licht() {
    this.szene.add(new THREE.HemisphereLight(0xffffff, 0xc5ced6, 1.15));
    const sonne = new THREE.DirectionalLight(0xffffff, 2.1);
    sonne.position.set(-22, 40, 18);
    sonne.castShadow = true;
    sonne.shadow.mapSize.set(this.mobil ? 1024 : 2048, this.mobil ? 1024 : 2048);
    Object.assign(sonne.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 5, far: 110 });
    sonne.shadow.bias = -0.0004;
    sonne.shadow.radius = 4;
    this.szene.add(sonne);
  }

  gelaende() {
    const boden = new THREE.Mesh(new THREE.CircleGeometry(60, 96), new THREE.MeshStandardMaterial({ color: FARBEN.boden, roughness: 1 }));
    boden.rotation.x = -Math.PI / 2;
    boden.position.y = -0.62;
    boden.receiveShadow = true;
    this.szene.add(boden);
    const raster = new THREE.GridHelper(60, 60, 0xc3ccd4, 0xd5dce2);
    raster.position.y = -0.61;
    raster.material.transparent = true;
    raster.material.opacity = 0.55;
    this.szene.add(raster);
    // Sockel unter dem Gebäude
    const form = this.form(UMRISS.map(([x, y]) => welt(x / 100, y / 100)));
    const sockel = new THREE.Mesh(this.extrudiert(form, 0.38), new THREE.MeshStandardMaterial({ color: 0xcfd7de, roughness: 0.9 }));
    sockel.position.y = -0.62;
    sockel.receiveShadow = true;
    sockel.castShadow = true;
    this.szene.add(sockel);
  }

  // THREE.Shape liegt in der x/y-Ebene; nach Drehung um -90° gilt: Form-y = -Welt-z
  form(punkte, loch = null) {
    const s = new THREE.Shape(punkte.map((p) => new THREE.Vector2(p.x, -p.y)));
    if (loch) s.holes.push(new THREE.Path(loch.map((p) => new THREE.Vector2(p.x, -p.y)).reverse()));
    return s;
  }

  extrudiert(form, tiefe) {
    const geo = new THREE.ExtrudeGeometry(form, { depth: tiefe, bevelEnabled: false, curveSegments: 1 });
    geo.rotateX(-Math.PI / 2);
    return geo;
  }

  geschoss(g) {
    const gruppe = new THREE.Group();
    gruppe.userData = { id: g.id, basis: EBENE[g.id], materialien: [] };
    const aussen = UMRISS.map(([x, y]) => welt(x / 100, y / 100));
    const innen = versetze(aussen, 0.32);
    const merke = (mat, basis = 1) => { mat.userData.basis = basis; gruppe.userData.materialien.push(mat); return mat; };

    // Rohdecke
    const platte = new THREE.Mesh(this.extrudiert(this.form(aussen), 0.26), merke(new THREE.MeshStandardMaterial({ color: FARBEN.platte, roughness: 0.85 })));
    platte.position.y = -0.26;
    platte.castShadow = true;
    platte.receiveShadow = true;
    gruppe.add(platte);
    const plattenKante = new THREE.LineSegments(new THREE.EdgesGeometry(platte.geometry, 25), merke(new THREE.LineBasicMaterial({ color: FARBEN.kante, transparent: true, opacity: 0.45 }), 0.45));
    plattenKante.position.y = -0.26;
    gruppe.add(plattenKante);

    // Grundriss als Oberfläche, auf den Umriss zugeschnitten
    const planGeo = new THREE.ShapeGeometry(this.form(innen));
    const pos = planGeo.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = -pos.getY(i);
      uv[i * 2] = x / PLAN_B + 0.5;
      uv[i * 2 + 1] = 1 - (z / PLAN_T + 0.5);
    }
    planGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    planGeo.rotateX(-Math.PI / 2);
    const textur = new THREE.TextureLoader().load(`plaene/${g.id}_3d.jpg`, () => this.zeichne());
    textur.colorSpace = THREE.SRGBColorSpace;
    textur.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const plan = new THREE.Mesh(planGeo, merke(new THREE.MeshStandardMaterial({ map: textur, roughness: 0.95, emissive: 0xffffff, emissiveMap: textur, emissiveIntensity: 0.22 })));
    plan.position.y = 0.004;
    plan.receiveShadow = true;
    gruppe.add(plan);

    const waende = this.waende?.[g.id];
    if (waende?.length) {
      // Echte Wände aus der Archicad-Planmappe: weiße Wandflächen, dunkle Schnittfläche oben (wie im Grundriss)
      const formen = waende.map((poly) => this.form(poly.map(([x, y]) => welt(x, y))));
      const wandGeo = this.extrudiert(formen, WAND[g.id]);
      const schnitt = merke(new THREE.MeshStandardMaterial({ color: 0x46525c, roughness: 0.8 }));
      const seite = merke(new THREE.MeshStandardMaterial({ color: 0xfafaf8, roughness: 0.82 }));
      const wand = new THREE.Mesh(wandGeo, [schnitt, seite]);
      wand.castShadow = true;
      wand.receiveShadow = true;
      gruppe.add(wand);
      const wandKante = new THREE.LineSegments(new THREE.EdgesGeometry(wandGeo, 35), merke(new THREE.LineBasicMaterial({ color: FARBEN.kante, transparent: true, opacity: 0.28 }), 0.28));
      gruppe.add(wandKante);
    } else {
      // Ersatz ohne Wanddaten: Außenwände wie aus Acrylglas
      const wandGeo = this.extrudiert(this.form(aussen, innen), WAND[g.id]);
      const wand = new THREE.Mesh(wandGeo, merke(new THREE.MeshStandardMaterial({
        color: FARBEN.glas, roughness: 0.25, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide,
      }), 0.2));
      wand.renderOrder = 2;
      gruppe.add(wand);
      gruppe.add(new THREE.LineSegments(new THREE.EdgesGeometry(wandGeo, 25), merke(new THREE.LineBasicMaterial({ color: FARBEN.kante, transparent: true, opacity: 0.32 }), 0.32)));
    }

    // Geschossbeschriftung an der linken Kante
    const schild = document.createElement('div');
    schild.className = 'modell-ebene';
    const kote = EBENE[g.id] === 0 ? '±0,00' : `+${EBENE[g.id].toFixed(2).replace('.', ',')}`;
    schild.innerHTML = `<b>${g.kurz}</b><span>${kote} m</span>`;
    const ebenenLabel = new CSS2DObject(schild);
    const links = welt(0.02, 0.6);
    ebenenLabel.position.set(links.x - 1.2, 0.2, links.y);
    gruppe.add(ebenenLabel);
    gruppe.userData.schild = schild;

    gruppe.position.y = EBENE[g.id];
    this.szene.add(gruppe);
    this.geschosse[g.id] = gruppe;
  }

  pin(st) {
    const gruppe = this.geschosse[st.geschoss];
    const p = welt(st.plan.x, st.plan.y);
    const farbe = new THREE.Color(this.farbeVon(st));
    const pin = new THREE.Group();
    pin.position.set(p.x, 0, p.y);
    const mat = (m, basis = 1) => { m.userData.basis = basis; gruppe.userData.materialien.push(m); return m; };
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.34, 40), mat(new THREE.MeshBasicMaterial({ color: farbe, transparent: true, opacity: 0.9, side: THREE.DoubleSide }), 0.9));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    const stab = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.25, 8), mat(new THREE.MeshStandardMaterial({ color: farbe })));
    stab.position.y = 0.63;
    const kopf = new THREE.Mesh(new THREE.SphereGeometry(0.17, 24, 16), mat(new THREE.MeshStandardMaterial({ color: farbe, emissive: farbe, emissiveIntensity: 0.35, roughness: 0.3 })));
    kopf.position.y = 1.3;
    kopf.castShadow = true;
    pin.add(ring, stab, kopf);

    const el = document.createElement('button');
    el.className = 'modell-pin';
    el.style.setProperty('--farbe', this.farbeVon(st));
    el.innerHTML = `<span class="nr">${st.nr}</span><span class="name">${st.raum.replace(/</g, '&lt;')}</span>`;
    el.title = `Nr. ${st.nr}: ${st.raum}`;
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => { e.stopPropagation(); this.oeffne(st.id); });
    el.addEventListener('pointerenter', () => this.animiere(220, (t) => kopf.scale.setScalar(1 + 0.5 * t)));
    el.addEventListener('pointerleave', () => this.animiere(220, (t) => kopf.scale.setScalar(1.5 - 0.5 * t)));
    const label = new CSS2DObject(el);
    label.position.y = 1.75;
    pin.add(label);
    pin.userData = { kopf, el };
    gruppe.add(pin);
    this.pins.set(st.id, pin);
  }

  // ---------------------------------------------------------------- Ablauf
  groesse() {
    const b = this.host.clientWidth, h = this.host.clientHeight;
    if (!b || !h) return;
    this.renderer.setSize(b, h);
    this.labels.setSize(b, h);
    this.kamera.aspect = b / h;
    this.kamera.fov = b / h < 0.8 ? 46 : 34;   // hochkant (Handy): weiterer Bildwinkel
    this.kamera.updateProjectionMatrix();
    this.zeichne();
  }

  start() {
    if (this.laeuft) return;
    this.laeuft = true;
    let letzte = performance.now();
    const schritt = (jetzt) => {
      if (!this.laeuft) return;
      const dt = jetzt - letzte; letzte = jetzt;
      for (const a of [...this.animationen]) a(jetzt, dt);
      this.steuerung.update();
      this.zeichne();
      requestAnimationFrame(schritt);
    };
    requestAnimationFrame(schritt);
  }

  stop() { this.laeuft = false; }

  zeichne() {
    this.renderer.render(this.szene, this.kamera);
    this.labels.render(this.szene, this.kamera);
  }

  animiere(dauer, fn, ease = leicht, verzoegerung = 0) {
    return new Promise((fertig) => {
      let beginn = null;
      const a = (jetzt) => {
        if (beginn === null) beginn = jetzt + verzoegerung;
        const t = Math.min(1, Math.max(0, (jetzt - beginn) / dauer));
        fn(ease(t));
        if (t >= 1) { this.animationen.delete(a); fertig(); }
      };
      this.animationen.add(a);
    });
  }

  flug(position, ziel, dauer = 1400) {
    const p0 = this.kamera.position.clone(), z0 = this.steuerung.target.clone();
    return this.animiere(dauer, (t) => {
      this.kamera.position.lerpVectors(p0, position, t);
      this.steuerung.target.lerpVectors(z0, ziel, t);
    }, weich);
  }

  deckkraft(gruppe, wert) {
    gruppe.userData.deckkraft = wert;
    for (const m of gruppe.userData.materialien) {
      m.opacity = m.userData.basis * wert;
      m.transparent = m.opacity < 0.999 || m.userData.basis < 1;
      m.depthWrite = m.userData.basis === 1 && wert > 0.95;
    }
    gruppe.visible = wert > 0.01;
    const labelDeckkraft = wert < 0.5 ? 0 : wert;  // HTML-Beschriftungen werden nicht verdeckt: blasse Geschosse ganz ohne Nummern
    if (gruppe.userData.schild) gruppe.userData.schild.style.opacity = labelDeckkraft;
    for (const pin of gruppe.children.filter((c) => c.userData.el)) {
      pin.userData.el.style.opacity = labelDeckkraft;
      pin.userData.el.style.pointerEvents = wert > 0.6 ? 'auto' : 'none';
    }
  }

  // Zielzustand je Geschoss: Höhe und Deckkraft
  zustand(fokus) {
    const reihe = Object.keys(this.geschosse);
    const f = reihe.indexOf(fokus);
    return Object.fromEntries(reihe.map((id, i) => {
      const basis = EBENE[id];
      if (fokus === 'alle') return [id, { y: basis + i * SPREIZUNG, d: 1 }];
      if (i === f) return [id, { y: basis + i * SPREIZUNG * 0.25, d: 1 }];
      if (i > f) return [id, { y: basis + i * SPREIZUNG + 14 + (i - f) * 6, d: 0 }];
      return [id, { y: basis + i * SPREIZUNG * 0.25, d: 0.22 }];
    }));
  }

  // Erster Auftritt: Geschosse steigen nacheinander auf, Kamera fliegt ein
  async auftritt(fokusStandort = null) {
    this.start();
    const ziel = this.zustand('alle');
    const reihe = Object.keys(this.geschosse);
    reihe.forEach((id) => { this.geschosse[id].position.y = ziel[id].y - 9; this.deckkraft(this.geschosse[id], 0); });
    for (const pin of this.pins.values()) pin.scale.setScalar(0.001);
    this.kamera.position.set(58, 66, 82);
    this.steuerung.target.set(0, 9, 0);
    const flug = this.flug(this.mobil ? new THREE.Vector3(40, 44, 62) : new THREE.Vector3(32, 36, 42), new THREE.Vector3(0, 10.5, 0), 2600);
    await Promise.all(reihe.map((id, i) => this.animiere(1100, (t) => {
      this.geschosse[id].position.y = ziel[id].y - 9 * (1 - t);
      this.deckkraft(this.geschosse[id], t);
    }, leicht, 250 + i * 220)));
    await Promise.all([...this.pins.values()].map((pin, i) => this.animiere(420, (t) => pin.scale.setScalar(Math.max(0.001, t)), (t) => {
      const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); // leichtes Überschwingen
    }, i * 18)));
    await flug;
    if (fokusStandort) this.markiere(fokusStandort);
    this.steuerung.autoRotate = !fokusStandort;
  }

  async zeigeGeschoss(fokus) {
    this.fokus = fokus;
    this.steuerung.autoRotate = false;
    const ziel = this.zustand(fokus);
    const anim = Object.entries(this.geschosse).map(([id, gruppe]) => {
      const y0 = gruppe.position.y, d0 = gruppe.userData.deckkraft ?? 1;
      gruppe.visible = true;
      return this.animiere(900, (t) => {
        gruppe.position.y = y0 + (ziel[id].y - y0) * t;
        const d = d0 + (ziel[id].d - d0) * t;
        gruppe.userData.deckkraft = d;
        this.deckkraft(gruppe, d);
      }, weich);
    });
    const blickY = fokus === 'alle' ? 10.5 : ziel[fokus].y + 1;
    const richtung = this.kamera.position.clone().sub(this.steuerung.target).setY(0).normalize();
    const abstand = fokus === 'alle' ? (this.mobil ? 66 : 53) : (this.mobil ? 34 : 27);
    const hoehe = fokus === 'alle' ? 25 : 19;
    const flug = this.flug(new THREE.Vector3(0, blickY, 0).add(richtung.multiplyScalar(abstand)).setY(blickY + hoehe), new THREE.Vector3(0, blickY, 0), 1100);
    await Promise.all([...anim, flug]);
  }

  markiere(id) {
    for (const [sid, pin] of this.pins) pin.userData.el.classList.toggle('aktiv', sid === id);
  }

  async oeffne(id) {
    const pin = this.pins.get(id);
    if (!pin) return;
    this.steuerung.autoRotate = false;
    const ort = new THREE.Vector3();
    pin.userData.kopf.getWorldPosition(ort);
    const richtung = this.kamera.position.clone().sub(ort).normalize();
    this.markiere(id);
    await this.flug(ort.clone().add(richtung.multiplyScalar(4.5)).add(new THREE.Vector3(0, 1.2, 0)), ort, 1000);
    this.beiAuswahl(id);
  }
}
