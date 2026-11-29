import { Viewer } from '@photo-sphere-viewer/core';
import { EquirectangularTilesAdapter } from './vendor/psv/equirectangular-tiles-adapter.js';
import { MarkersPlugin } from './vendor/psv/markers-plugin.js';
import { GyroscopePlugin } from './vendor/psv/gyroscope-plugin.js';

// ---------------------------------------------------------------------------
// Grundeinstellungen
// ---------------------------------------------------------------------------
const GEWERKE = [
  { id: 'elektro', name: 'Elektro', farbe: '#e0a800' },
  { id: 'sanitaer', name: 'Sanitär', farbe: '#1f78c8' },
  { id: 'heizung', name: 'Heizung', farbe: '#d2402f' },
  { id: 'lueftung', name: 'Lüftung', farbe: '#1f9a8a' },
  { id: 'rohbau', name: 'Rohbau / Statik', farbe: '#7a5a48' },
  { id: 'mangel', name: 'Mangel / Klärung', farbe: '#c2185b' },
  { id: 'sonstiges', name: 'Sonstiges', farbe: '#7d8790' },
];
const ZOOM_START = 10;
const GEWERK = Object.fromEntries(GEWERKE.map((k) => [k.id, k]));
const SPRACHE = {
  zoom: 'Zoom', zoomOut: 'Verkleinern', zoomIn: 'Vergrößern',
  moveUp: 'Nach oben', moveDown: 'Nach unten', moveLeft: 'Nach links', moveRight: 'Nach rechts',
  description: 'Beschreibung', download: 'Herunterladen', fullscreen: 'Vollbild', loading: 'Lädt …',
  menu: 'Menü', close: 'Schließen', twoFingers: 'Mit zwei Fingern bewegen',
  ctrlZoom: 'Strg + Mausrad zum Zoomen', loadError: 'Das Panorama konnte nicht geladen werden.',
  webglError: 'Dieser Browser kann keine 360°-Bilder anzeigen (WebGL fehlt).',
};

// ---------------------------------------------------------------------------
// Zustand
// ---------------------------------------------------------------------------
let daten;                                              // rundgang.json – Grunddaten
let bearbeitung = { markierungen: [], positionen: {}, ausrichtung: {} }; // eigene Ergänzungen
let standorte = [];                                     // in Aufnahmereihenfolge
let aktuell = 0;
let planGeschoss = null;
let ansicht = 'raeume';
let setzModus = false;
let bearbeitenModus = false;
let viewer, markers, gyroskop;
let offeneMarkierung = null;
let ungespeichert = false;
let kannSpeichern = true;                               // false in der Online-Fassung ohne Server
const gewerkFilter = new Set(GEWERKE.map((k) => k.id));

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const geschoss = (id) => daten.geschosse.find((g) => g.id === id);
const wohnung = (id) => daten.wohnungen.find((w) => w.id === id);
const position = (st) => bearbeitung.positionen[st.id] || st.plan;
const indexVon = (id) => standorte.findIndex((s) => s.id === id);
// Ausrichtung: Panorama-Yaw (Bogenmaß), der im Plan nach oben zeigt
const ausrichtung = (st) => bearbeitung.ausrichtung?.[st.id] ?? st.blickrichtung ?? null;
const PLAN_PX = { breite: 1920, hoehe: 2797, proMeter: 137 }; // Planausschnitt: ca. 137 px je Meter
// Richtung im Plan von a nach b, im Uhrzeigersinn ab „oben“, in Bogenmaß
function planWinkel(a, b) {
  return Math.atan2((b.x - a.x) * PLAN_PX.breite, -(b.y - a.y) * PLAN_PX.hoehe);
}
function planAbstand(a, b) {
  return Math.hypot((b.x - a.x) * PLAN_PX.breite, (b.y - a.y) * PLAN_PX.hoehe) / PLAN_PX.proMeter;
}
const normWinkel = (w) => Math.atan2(Math.sin(w), Math.cos(w));

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
async function start() {
  daten = await (await fetch('data/rundgang.json', { cache: 'no-cache' })).json();
  try {
    const antwort = await fetch('data/bearbeitung.json', { cache: 'no-cache' });
    if (antwort.ok) {
      const geladen = await antwort.json();
      bearbeitung.markierungen = geladen.markierungen || [];
      bearbeitung.positionen = geladen.positionen || {};
      bearbeitung.ausrichtung = geladen.ausrichtung || {};
    }
  } catch { /* noch nichts bearbeitet */ }
  kannSpeichern = daten.nurLesen !== true;

  standorte = [...daten.standorte].sort((a, b) => a.nr - b.nr);
  $('#projekt-titel').textContent = daten.projekt;
  $('#begehung-titel').textContent = `${daten.projektZusatz}. ${daten.begehung.titel}, ${standorte.length} Aufnahmen`;
  document.title = `${daten.projekt} – Rundgang`;

  const ausAdresse = indexVon(location.hash.slice(1));
  aktuell = ausAdresse >= 0 ? ausAdresse : 0;
  planGeschoss = standorte[aktuell].geschoss;

  if (!kannSpeichern) {
    $('#markierung-setzen').hidden = true;
    $('.fuss').hidden = true;
  }
  if (window.rundgangAbmelden) {
    const abmelden = document.createElement('button');
    abmelden.className = 'text-knopf abmelden';
    abmelden.textContent = 'Abmelden';
    abmelden.addEventListener('click', window.rundgangAbmelden);
    $('.kopf').append(abmelden);
  }

  baueViewer();
  $('#markierung-kategorie').innerHTML = GEWERKE.map((k) => `<option value="${k.id}">${esc(k.name)}</option>`).join('');
  $('#kategorie-filter').innerHTML = GEWERKE.map((k) => `<button class="kat-chip" data-kat="${k.id}" style="--farbe:${k.farbe}">${esc(k.name)}</button>`).join('');
  baueMarkierungsListe();
  bindeBedienung();
  aktualisiere();
  if (ausAdresse < 0) oeffneModell({ landung: true });
  window.addEventListener('resize', passePlaeneAn);
}

// ---------------------------------------------------------------------------
// 360°-Ansicht
// ---------------------------------------------------------------------------
function panorama(st) {
  return {
    baseUrl: `tiles/${st.id}/vorschau.jpg`,
    levels: daten.kacheln.stufen,
    // Online liegt die volle Auflösung in eigenen Speicherorten (GitHub-Grenze 1 GB je Seite)
    tileUrl: (spalte, zeile, stufe) => `${(stufe === 3 && daten.l3Basis?.[st.id]) || ''}tiles/${st.id}/L${stufe}/${zeile}_${spalte}.jpg`,
  };
}

function baueViewer() {
  viewer = new Viewer({
    container: 'viewer',
    adapter: EquirectangularTilesAdapter.withConfig({ showErrorTile: true, baseBlur: true, antialias: true }),
    panorama: panorama(standorte[aktuell]),
    plugins: [
      MarkersPlugin.withConfig({ markers: [] }),
      GyroscopePlugin.withConfig({ touchmove: true, absolutePosition: false, moveMode: 'smooth' }),
    ],
    navbar: false,
    minFov: 8,
    maxFov: 110,
    defaultZoomLvl: ZOOM_START,
    mousewheelCtrlKey: false,
    touchmoveTwoFingers: false,
    lang: SPRACHE,
  });
  markers = viewer.getPlugin(MarkersPlugin);
  gyroskop = viewer.getPlugin(GyroscopePlugin);
  window.rundgang = { viewer, markers, gyroskop }; // für Fehlersuche in der Browser-Konsole

  // Bewegungssteuerung nur anbieten, wo es einen Lagesensor gibt (Handy, Tablet)
  const touchGeraet = matchMedia('(pointer: coarse)').matches;
  gyroskop.isSupported().then((ja) => { $('#bewegung').hidden = !(ja && touchGeraet); });
  gyroskop.addEventListener('gyroscope-updated', ({ gyroscopeEnabled }) => {
    $('#bewegung').setAttribute('aria-pressed', String(gyroscopeEnabled));
    $('#bewegung').classList.toggle('an', gyroscopeEnabled);
    aktualisiereVollbildInfo();
  });

  viewer.addEventListener('ready', () => { setzeMarkierungen(); aktualisiereBlickkegel(); }, { once: true });
  let blickAnfrage = 0;
  const blickNachfuehren = () => {
    if (blickAnfrage) return;
    blickAnfrage = requestAnimationFrame(() => { blickAnfrage = 0; aktualisiereBlickkegel(); });
  };
  viewer.addEventListener('position-updated', blickNachfuehren);
  viewer.addEventListener('zoom-updated', blickNachfuehren);
  viewer.addEventListener('click', ({ data }) => {
    if (!setzModus || data.rightclick) return;
    beendeSetzModus();
    oeffneMarkierungsDialog({
      neu: true,
      markierung: {
        id: `m${Date.now().toString(36)}`, standort: standorte[aktuell].id,
        yaw: data.yaw, pitch: data.pitch, kategorie: 'elektro', titel: '', text: '',
        erstellt: new Date().toISOString(),
      },
    });
  });
  markers.addEventListener('select-marker', ({ marker }) => {
    if (marker.data?.ziel) { laufeZu(marker.data); return; }
    if (!kannSpeichern) return;
    const m = bearbeitung.markierungen.find((x) => x.id === marker.id);
    if (m) oeffneMarkierungsDialog({ neu: false, markierung: { ...m } });
  });
}

// „Hingehen“: zum Wegpunkt drehen und hineinzoomen, dann überblenden und im neuen Bild ankommen
let unterwegs = false;
async function laufeZu({ ziel, yaw }) {
  if (unterwegs) return;
  unterwegs = true;
  document.body.classList.add('laedt');
  try {
    const zoom = viewer.getZoomLevel();
    await viewer.animate({ yaw, pitch: -0.08, zoom: Math.min(100, zoom + 30), speed: 520 });
    await zeige(indexVon(ziel), { blickVon: standorte[aktuell], laufen: true });
  } finally {
    unterwegs = false;
    document.body.classList.remove('laedt');
  }
}

async function zeige(index, { ziel = null, blickVon = null, laufen = false } = {}) {
  if (index < 0 || index >= standorte.length) return;
  const wechsel = index !== aktuell;
  const vorher = standorte[aktuell];
  const neu = standorte[index];
  aktuell = index;
  planGeschoss = neu.geschoss;
  aktualisiere();
  if (wechsel) {
    let blick;
    const altOffset = ausrichtung(vorher);
    const neuOffset = ausrichtung(neu);
    const rueckTuer = tuerZu(neu, vorher);
    if (ziel) blick = { yaw: ziel.yaw, pitch: ziel.pitch };
    else if (neuOffset !== null && (altOffset !== null || blickVon) && vorher.geschoss === neu.geschoss) {
      // Blickrichtung im Plan beibehalten bzw. in Laufrichtung ankommen
      const planRichtung = blickVon
        ? planWinkel(position(blickVon), position(neu))
        : viewer.getPosition().yaw - altOffset;
      blick = { yaw: normWinkel(neuOffset + planRichtung), pitch: 0 };
    } else if (rueckTuer !== null && blickVon) {
      // Durch eine Tür gekommen: mit dem Rücken zur Tür in den Raum schauen
      blick = { yaw: normWinkel(rueckTuer + Math.PI), pitch: 0 };
    }
    markers.clearMarkers();
    const startZoom = laufen ? Math.min(100, (ZOOM_START) + 22) : (ziel ? 55 : undefined);
    const optionen = { transition: { speed: laufen ? 520 : 400, rotation: false }, showLoader: false, position: blick, zoom: startZoom };
    document.body.classList.add('panorama-laedt');
    const fertig = () => { if (aktuell === index) document.body.classList.remove('panorama-laedt'); };
    viewer.addEventListener('panorama-loaded', fertig, { once: true });
    setTimeout(fertig, 15000);
    try {
      await viewer.setPanorama(panorama(neu), optionen);
    } catch (fehler) {
      // Abgebrochen, weil schon das nächste Bild gewählt wurde: nichts zu tun
      if (aktuell !== index || /abort/i.test(String(fehler?.message))) return;
      // Sonst einmal neu versuchen (z. B. kurze Netzunterbrechung), Fehlermeldung ausblenden
      await new Promise((ok) => setTimeout(ok, 600));
      viewer.overlay?.hide();
      try { await viewer.setPanorama(panorama(neu), { ...optionen, transition: false, showLoader: true }); } catch { return; }
    }
    viewer.overlay?.hide();
    setzeMarkierungen();
    if (laufen) viewer.animate({ zoom: ZOOM_START, speed: 650 });
  } else if (ziel) {
    viewer.animate({ yaw: ziel.yaw, pitch: ziel.pitch, zoom: 55, speed: 700 });
  }
}

// Panorama-Winkel (Bogenmaß) der Tür, durch die man von st nach ziel geht – oder null
function tuerEintrag(st, ziel) {
  return (st.tueren || []).find(([, ziele]) => ziele.includes(ziel.nr))
    || (gleicherBereich(st, ziel) ? (st.tueren || []).find(([, ziele]) => ziele.includes('*')) : null);
}
function tuerZu(st, ziel) {
  const t = tuerEintrag(st, ziel);
  return t ? (t[0] - 180) * Math.PI / 180 : null;
}

function gleicherBereich(a, b) {
  return a.geschoss === b.geschoss && (a.wohnung === b.wohnung || Math.abs(indexVon(a.id) - indexVon(b.id)) === 1);
}

// Nachbarn: gleiche Wohnung und gleiches Geschoss, Reihenfolge-Nachbarn und alles, was über eine Tür/Treppe erreichbar ist
function nachbarn(st) {
  const ueberTuer = new Set((st.tueren || []).flatMap(([, ziele]) => ziele.filter((z) => z !== '*')));
  return standorte.filter((s) => s.id !== st.id && (gleicherBereich(st, s) || ueberTuer.has(s.nr)));
}

const KAMERA_HOEHE = 1.05; // m – Kamerahöhe über dem Boden (aus Türschwellen und Wandfuß geeicht)

function wegpunkte(st) {
  const offset = ausrichtung(st);
  const von = position(st);
  const i = indexVon(st.id);
  const sichtbar = new Set(st.sichtbar || []);
  const abstandIndex = (n) => Math.abs(indexVon(n.id) - i);
  const kandidaten = [];
  const tueren = new Map();   // Türwinkel -> { abstand, ziele[] }
  for (const n of nachbarn(st)) {
    const gleichesGeschoss = n.geschoss === st.geschoss;
    const abstand = planAbstand(von, position(n));
    // Tür, die im Foto ausdrücklich zu diesem Ziel vermessen wurde, hat Vorrang
    const explizit = (st.tueren || []).some(([, ziele]) => ziele.includes(n.nr));
    // Ziel frei sichtbar (breiter Korridor ohne Wand): Bodenmarke genau dort, wo die Kamera beim nächsten Foto stand
    if (!explizit && offset !== null && gleichesGeschoss && sichtbar.has(n.nr) && abstand < 8) {
      kandidaten.push({ n, yaw: normWinkel(offset + planWinkel(von, position(n))), d: Math.max(0.8, abstand), tuer: false });
      continue;
    }
    const t = tuerEintrag(st, n);
    if (t) {
      const yaw = normWinkel((t[0] - 180) * Math.PI / 180);
      const e = tueren.get(yaw) || { abstand: t[2] ?? null, ziele: [] };
      e.ziele.push(n);
      tueren.set(yaw, e);
    }
  }
  // Je Tür nur ein Schild: das Ziel, das in der Aufnahme-Reihenfolge am nächsten liegt
  for (const [yaw, { abstand, ziele }] of tueren) {
    ziele.sort((a, b) => abstandIndex(a) - abstandIndex(b));
    const n = ziele[0];
    // Kein Bodenring bei Treppen (anderes Geschoss), Schacht-Nahaufnahmen und Wegen ins Treppenhaus
    const boden = abstand && n.geschoss === st.geschoss && !/Schacht/.test(n.raum) && n.wohnung === st.wohnung
      ? Math.max(0.7, Math.min(abstand, 8)) : null;
    kandidaten.push({ n, yaw, d: boden, tuer: true });
  }
  // Wichtigste zuerst: nächstes/vorheriges Foto, dann Türen, dann nahe Ziele.
  // Pro Blickrichtung (±22°) nur ein Wegpunkt, insgesamt höchstens 5.
  kandidaten.sort((a, b) => (Math.min(abstandIndex(a.n), 2) - Math.min(abstandIndex(b.n), 2))
    || (b.tuer - a.tuer) || ((a.d ?? 99) - (b.d ?? 99)));
  const gewaehlt = [];
  const gezeigt = new Set();
  for (const k of kandidaten) {
    if (gewaehlt.length >= 5) break;
    if (gezeigt.has(k.n.id)) continue;
    if (gewaehlt.some((g) => Math.abs(normWinkel(g.yaw - k.yaw)) < 0.38)) continue;
    gewaehlt.push(k);
    gezeigt.add(k.n.id);
  }
  const ergebnis = [];
  for (const { n, yaw, d, tuer } of gewaehlt) {
    if (d) {
      ergebnis.push(bodenmarke(n, yaw, d));
      ergebnis.push(schild(n, yaw, -Math.atan(KAMERA_HOEHE / (d + RING)) + 0.06, tuer));   // knapp über dem Ring
    } else {
      ergebnis.push(schild(n, yaw, -0.02, tuer));
    }
  }
  return ergebnis;
}

// Andere Wohnung: der Weg führt durchs Treppenhaus – das steht auf dem Schild statt eines fremden Raumnamens
function schildText(n) {
  const hier = standorte[aktuell];
  if (n.wohnung !== hier.wohnung) return `Treppenhaus · ${wohnung(n.wohnung).name || geschoss(n.geschoss).kurz}`;
  return kurzRaum(n) + (n.geschoss !== hier.geschoss ? ` · ${geschoss(n.geschoss).kurz}` : '');
}

function schild(n, yaw, pitch, tuer) {
  return {
    id: `nav-${n.id}`,
    position: { yaw, pitch },
    html: `<div class="wegpunkt${tuer ? ' wegpunkt-tuer' : ''}"><span class="wegpunkt-nr">${n.nr}</span><span class="wegpunkt-text">${esc(schildText(n))}</span></div>`,
    size: { width: 190, height: 40 },
    anchor: 'center center',
    zIndex: 6,
    data: { ziel: n.id, yaw },
  };
}

// Ellipse auf dem Boden, perspektivisch richtig (Kreis mit RING Radius in Abstand d)
const RING = 0.24;
function bodenmarke(n, yaw, d) {
  const punkte = [];
  for (let k = 0; k < 96; k++) {
    const a = (k / 96) * Math.PI * 2;
    const vor = d + RING * Math.cos(a);
    const seit = RING * Math.sin(a);
    punkte.push([yaw + Math.atan2(seit, vor), -Math.atan(KAMERA_HOEHE / Math.hypot(vor, seit))]);
  }
  return {
    id: `nav-boden-${n.id}`,
    polygon: punkte,
    svgStyle: { fill: 'rgba(31,95,174,0.42)', stroke: '#ffffff', strokeWidth: '3.5px', strokeLinejoin: 'round' },
    className: 'bodenmarke',
    zIndex: 4,
    data: { ziel: n.id, yaw },
  };
}

const kurzRaum = (st) => st.raum.replace(/^\d+\.\d+\s*/, '').split(' / ')[0].split(' – ')[0].replace(/\s*\(.*\)$/, '');

// Vorschaubilder der Nachbarräume vorladen, damit der Wechsel ohne Wartezeit klappt
const vorgeladen = new Set();
function ladeNachbarnVor(st) {
  const ziele = [...nachbarn(st), standorte[indexVon(st.id) + 1], standorte[indexVon(st.id) - 1]].filter(Boolean);
  for (const n of ziele) {
    if (vorgeladen.has(n.id)) continue;
    vorgeladen.add(n.id);
    const bild = new Image();
    bild.decoding = 'async';
    bild.src = `tiles/${n.id}/vorschau.jpg`;
  }
}

function setzeMarkierungen() {
  const st = standorte[aktuell];
  setTimeout(() => ladeNachbarnVor(st), 600);
  markers.setMarkers([
    ...wegpunkte(st),
    ...bearbeitung.markierungen.filter((m) => m.standort === st.id).map((m) => {
      const k = GEWERK[m.kategorie] || GEWERK.sonstiges;
      return {
        id: m.id,
        position: { yaw: m.yaw, pitch: m.pitch },
        html: `<div class="mk" style="--farbe:${k.farbe}"></div>`,
        size: { width: 24, height: 24 },
        anchor: 'center center',
        tooltip: { content: `<b>${esc(m.titel)}</b>${esc(k.name)}${m.text ? `<br>${esc(m.text)}` : ''}`, position: 'top center' },
      };
    }),
  ]);
}

// ---------------------------------------------------------------------------
// Anzeige
// ---------------------------------------------------------------------------
function aktualisiere() {
  const st = standorte[aktuell];
  const w = wohnung(st.wohnung);
  $('#ort-nr').textContent = st.nr;
  $('#ort-raum').textContent = st.raum;
  const vermutet = st.sicherheit === 'hoch' ? '' : `, <span class="vermutet" title="Die Raumzuordnung ist nicht ganz sicher">Raum vermutet</span>`;
  $('#ort-detail').innerHTML = `${esc(w.name)}, ${esc(geschoss(st.geschoss).name)}, aufgenommen ${esc(st.zeit.slice(0, 5))} Uhr${vermutet}`;
  $('#bauteile-liste').innerHTML = st.bauteile.split(';').map((b) => `<li>${esc(b.trim())}</li>`).join('');

  const vor = standorte[aktuell - 1];
  const nach = standorte[aktuell + 1];
  $('#vorheriger').disabled = !vor;
  $('#naechster').disabled = !nach;
  $('#vorheriger').title = vor ? `Nr. ${vor.nr}: ${vor.raum}` : '';
  $('#naechster').title = nach ? `Nr. ${nach.nr}: ${nach.raum}` : '';
  $('#nav-position').textContent = `${aktuell + 1} von ${standorte.length}`;

  if (history.replaceState) history.replaceState(null, '', `#${st.id}`);
  aktualisiereVollbildInfo();
  zeichnePlaene();
  baueRaumListe();
}

function baueGeschossKnoepfe(container) {
  container.innerHTML = daten.geschosse.map((g) =>
    `<button class="geschoss-knopf${g.id === planGeschoss ? ' aktiv' : ''}" data-geschoss="${g.id}" title="${esc(g.name)}">${esc(g.kurz)}</button>`,
  ).join('');
}

function zeichnePlan(rahmen) {
  const g = geschoss(planGeschoss);
  const bild = rahmen.querySelector('.plan-bild');
  if (bild.getAttribute('src') !== g.plan) bild.setAttribute('src', g.plan);
  const st = standorte[aktuell];
  const p0 = position(st);
  const kegel = st.geschoss === planGeschoss && ausrichtung(st) !== null
    ? `<svg class="blickkegel" style="left:${p0.x * 100}%;top:${p0.y * 100}%" viewBox="-100 -100 200 200" aria-hidden="true"><path/></svg>`
    : '';
  rahmen.querySelector('.plan-punkte').innerHTML = kegel + standorte
    .filter((s) => s.geschoss === planGeschoss)
    .map((s) => {
      const p = position(s);
      return `<div class="plan-punkt${s.id === st.id ? ' aktiv' : ''}" data-id="${s.id}" style="left:${p.x * 100}%;top:${p.y * 100}%;--farbe:${wohnung(s.wohnung).farbe}" title="Nr. ${s.nr}: ${esc(s.raum)}">${s.nr}</div>`;
    }).join('');
  aktualisiereBlickkegel();
}

// Blickkegel im Plan: dreht sich mit der Ansicht, Öffnung = sichtbarer Bildwinkel
function aktualisiereBlickkegel() {
  const st = standorte[aktuell];
  const offset = ausrichtung(st);
  if (offset === null || !viewer) return;
  const winkel = (viewer.getPosition().yaw - offset) * 180 / Math.PI;
  const halb = Math.min(80, (viewer.state.hFov || 90) / 2) * Math.PI / 180;
  const r = 96;
  const pfad = `M0 0 L${(r * Math.sin(-halb)).toFixed(1)} ${(-r * Math.cos(halb)).toFixed(1)} A${r} ${r} 0 0 1 ${(r * Math.sin(halb)).toFixed(1)} ${(-r * Math.cos(halb)).toFixed(1)} Z`;
  document.querySelectorAll('.blickkegel').forEach((k) => {
    k.style.transform = `translate(-50%, -50%) rotate(${winkel}deg)`;
    k.querySelector('path').setAttribute('d', pfad);
  });
}

function zeichnePlaene() {
  baueGeschossKnoepfe($('#geschoss-auswahl'));
  baueGeschossKnoepfe($('#geschoss-auswahl-gross'));
  zeichnePlan($('#plan-klein'));
  zeichnePlan($('#plan-gross-rahmen'));
  passePlaeneAn();
}

// Plan unverzerrt in den Rahmen einpassen, damit die Punkte exakt sitzen
function passePlanAn(box, rahmen) {
  const bild = rahmen.querySelector('.plan-bild');
  const passe = () => {
    if (!bild.naturalWidth || !box.clientWidth) return;
    const verh = bild.naturalWidth / bild.naturalHeight;
    let b = box.clientWidth;
    let h = b / verh;
    if (h > box.clientHeight) { h = box.clientHeight; b = h * verh; }
    rahmen.style.width = `${b}px`;
    rahmen.style.height = `${h}px`;
  };
  if (bild.complete) passe(); else bild.addEventListener('load', passe, { once: true });
}

function passePlaeneAn() {
  passePlanAn($('#plan-klein-box'), $('#plan-klein'));
  if (!$('#plan-gross').hidden) passePlanAn($('#plan-gross-box'), $('#plan-gross-rahmen'));
}

// Räume des gewählten Geschosses, nach Wohnung gruppiert
function baueRaumListe() {
  const html = [];
  for (const w of daten.wohnungen) {
    const eintraege = standorte.filter((s) => s.wohnung === w.id && s.geschoss === planGeschoss);
    if (!eintraege.length) continue;
    html.push(`<div class="wohnung-kopf" style="--farbe:${w.farbe}">${esc(w.name)} <span>${esc(w.lage)}</span></div>`);
    for (const s of eintraege) {
      const anzahl = bearbeitung.markierungen.filter((m) => m.standort === s.id).length;
      html.push(`<button class="eintrag${s.id === standorte[aktuell].id ? ' aktiv' : ''}" data-id="${s.id}">
        <img src="tiles/${s.id}/mini.jpg" alt="" loading="lazy">
        <span><div class="raum"><b>${s.nr}</b>${esc(s.raum)}</div>
        <div class="klein">${esc(s.zeit.slice(0, 5))} Uhr${anzahl ? `, ${anzahl} Markierung${anzahl === 1 ? '' : 'en'}` : ''}</div></span>
      </button>`);
    }
  }
  const liste = $('#standort-liste');
  liste.innerHTML = html.join('');
  // Auf dem Handy nicht automatisch scrollen, sonst verschwindet der Grundriss aus dem Blick
  if (!matchMedia('(max-width: 760px)').matches) liste.querySelector('.eintrag.aktiv')?.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------------------
// Markierungen
// ---------------------------------------------------------------------------
function baueMarkierungsListe() {
  const suche = $('#markierung-suche').value.trim().toLowerCase();
  const liste = bearbeitung.markierungen
    .filter((m) => gewerkFilter.has(m.kategorie))
    .filter((m) => {
      if (!suche) return true;
      const st = standorte[indexVon(m.standort)];
      return [m.titel, m.text, GEWERK[m.kategorie]?.name, st?.raum, wohnung(st?.wohnung)?.name].join(' ').toLowerCase().includes(suche);
    })
    .sort((a, b) => a.standort.localeCompare(b.standort));
  $('#markierung-liste').innerHTML = liste.map((m) => {
    const st = standorte[indexVon(m.standort)];
    const k = GEWERK[m.kategorie] || GEWERK.sonstiges;
    return `<button class="eintrag markierung-eintrag" data-markierung="${m.id}" style="--farbe:${k.farbe}">
      <span class="punkt"></span>
      <span><div class="raum">${esc(m.titel)}</div>
      <div class="klein">${esc(k.name)}, Nr. ${st?.nr} ${esc(st?.raum)} (${esc(wohnung(st?.wohnung)?.name)})</div>
      ${m.text ? `<div class="klein">${esc(m.text)}</div>` : ''}</span>
    </button>`;
  }).join('');
  const gesamt = bearbeitung.markierungen.length;
  $('#markierung-leer').hidden = gesamt > 0;
  $('#markierung-leer').innerHTML = kannSpeichern
    ? 'Noch keine Markierungen. Öffne einen Raum und tippe unten auf <b>Markierung setzen</b>.'
    : 'In diesem Rundgang sind noch keine Markierungen eingetragen.';
  $('#markierungen-anzahl').textContent = gesamt ? `(${gesamt})` : '';
  document.querySelectorAll('.kat-chip').forEach((c) => c.classList.toggle('aus', !gewerkFilter.has(c.dataset.kat)));
}

function starteSetzModus() {
  setzModus = true;
  document.body.classList.add('setzen');
  $('#setz-hinweis').hidden = false;
  $('#markierung-setzen').classList.add('an');
  $('#markierung-setzen').textContent = 'Setzen abbrechen';
}

function beendeSetzModus() {
  setzModus = false;
  document.body.classList.remove('setzen');
  $('#setz-hinweis').hidden = true;
  $('#markierung-setzen').classList.remove('an');
  $('#markierung-setzen').textContent = 'Markierung setzen';
}

function oeffneMarkierungsDialog(auftrag) {
  offeneMarkierung = auftrag;
  const m = auftrag.markierung;
  $('#markierung-dialog-titel').textContent = auftrag.neu ? 'Neue Markierung' : 'Markierung bearbeiten';
  $('#markierung-kategorie').value = m.kategorie;
  $('#markierung-titel').value = m.titel;
  $('#markierung-text').value = m.text;
  $('#markierung-loeschen').hidden = auftrag.neu;
  $('#markierung-dialog').hidden = false;
  setTimeout(() => $('#markierung-titel').focus(), 30);
}

function schliesseMarkierungsDialog() {
  $('#markierung-dialog').hidden = true;
  offeneMarkierung = null;
}

function markierungSpeichern(ereignis) {
  ereignis.preventDefault();
  const m = offeneMarkierung.markierung;
  m.kategorie = $('#markierung-kategorie').value;
  m.titel = $('#markierung-titel').value.trim();
  m.text = $('#markierung-text').value.trim();
  m.geaendert = new Date().toISOString();
  const i = bearbeitung.markierungen.findIndex((x) => x.id === m.id);
  if (i >= 0) bearbeitung.markierungen[i] = m; else bearbeitung.markierungen.push(m);
  schliesseMarkierungsDialog();
  nachAenderung();
}

function markierungLoeschen() {
  const m = offeneMarkierung.markierung;
  if (!confirm(`Markierung „${m.titel}“ löschen?`)) return;
  bearbeitung.markierungen = bearbeitung.markierungen.filter((x) => x.id !== m.id);
  schliesseMarkierungsDialog();
  nachAenderung();
}

function nachAenderung() {
  setzeMarkierungen();
  baueMarkierungsListe();
  aktualisiere();
  speichern();
}

// ---------------------------------------------------------------------------
// Speichern über den lokalen Server (Rundgang starten.cmd)
// ---------------------------------------------------------------------------
async function speichern() {
  ungespeichert = true;
  const status = $('#speicher-status');
  status.textContent = 'Wird gespeichert …';
  try {
    const antwort = await fetch('api/bearbeitung', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, ...bearbeitung }),
    });
    if (!antwort.ok) throw new Error(antwort.status);
    const { gespeichert } = await antwort.json();
    ungespeichert = false;
    status.textContent = `Gespeichert um ${gespeichert.slice(11, 16)} Uhr`;
    $('#speichern-knopf').hidden = true;
  } catch {
    status.textContent = 'Nicht gespeichert: Der Rundgang wurde nicht über „Rundgang starten“ geöffnet.';
    $('#speichern-knopf').hidden = false;
  }
}

function alsDateiHerunterladen() {
  const blob = new Blob([JSON.stringify({ version: 1, ...bearbeitung }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bearbeitung.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------------------------------------------------------------------------
// Plan: Punkt antippen öffnet den Standort, im Bearbeitungsmodus verschieben
// ---------------------------------------------------------------------------
function bindePlan(rahmen) {
  let zug = null;
  rahmen.addEventListener('pointerdown', (e) => {
    const punkt = e.target.closest('.plan-punkt');
    if (!punkt) {
      if (bearbeitenModus) richteAus(rahmen, e);
      return;
    }
    e.preventDefault();
    if (!bearbeitenModus) {
      zeige(indexVon(punkt.dataset.id));
      $('#plan-gross').hidden = true;
      return;
    }
    zug = { punkt, id: punkt.dataset.id };
    punkt.classList.add('zieht');
    punkt.setPointerCapture(e.pointerId);
  });
  rahmen.addEventListener('pointermove', (e) => {
    if (!zug) return;
    const r = rahmen.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    zug.punkt.style.left = `${x * 100}%`;
    zug.punkt.style.top = `${y * 100}%`;
    zug.pos = { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
  });
  const ende = () => {
    if (!zug) return;
    if (zug.pos) {
      bearbeitung.positionen[zug.id] = zug.pos;
      zeichnePlaene();
      speichern();
    }
    zug = null;
  };
  rahmen.addEventListener('pointerup', ende);
  rahmen.addEventListener('pointercancel', ende);
}

// Ausrichten: Bildmitte zeigt auf eine Stelle, dieselbe Stelle im Plan antippen
function richteAus(rahmen, e) {
  const st = standorte[aktuell];
  if (st.geschoss !== planGeschoss) return;
  const r = rahmen.getBoundingClientRect();
  const ziel = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  const offset = normWinkel(viewer.getPosition().yaw - planWinkel(position(st), ziel));
  bearbeitung.ausrichtung[st.id] = Math.round(offset * 10000) / 10000;
  zeichnePlaene();
  setzeMarkierungen();
  speichern();
}

// ---------------------------------------------------------------------------
// Link zum aktuellen Standort teilen (Handy: Teilen-Menü, PC: in die Zwischenablage)
// ---------------------------------------------------------------------------
async function teileStandort() {
  const st = standorte[aktuell];
  const url = `${location.origin}${location.pathname}#${st.id}`;
  const titel = `Nr. ${st.nr}: ${st.raum} – ${wohnung(st.wohnung).name}`;
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ title: titel, url });
      return;
    }
    await navigator.clipboard.writeText(url);
    meldung('Link zu diesem Standort kopiert');
  } catch (fehler) {
    if (fehler?.name === 'AbortError') return;
    // Ausweg ohne Zwischenablage-Berechtigung: unsichtbares Textfeld kopieren
    const feld = document.createElement('textarea');
    feld.value = url;
    feld.setAttribute('readonly', '');
    feld.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(feld);
    feld.select();
    const ok = document.execCommand('copy');
    feld.remove();
    meldung(ok ? 'Link zu diesem Standort kopiert' : url);
  }
}

function meldung(text) {
  let el = $('#meldung');
  if (!el) {
    el = document.createElement('div');
    el.id = 'meldung';
    el.className = 'meldung';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = text;
  el.classList.add('sichtbar');
  clearTimeout(el.timer);
  el.timer = setTimeout(() => el.classList.remove('sichtbar'), 2200);
}

// ---------------------------------------------------------------------------
// Vollbild
// ---------------------------------------------------------------------------
const istInstalliert = () => matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || navigator.standalone === true;

function setzeVollbild(an) {
  document.body.classList.toggle('vollbild', an);
  if (an && document.fullscreenEnabled && !document.fullscreenElement) {
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  } else if (!an && document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  aktualisiereVollbildInfo();
  // Panorama an die neue Fläche anpassen
  requestAnimationFrame(() => viewer?.autoSize());
  setTimeout(() => viewer?.autoSize(), 350);
}

function aktualisiereVollbildInfo() {
  const st = standorte[aktuell];
  if (!st) return;
  $('#vb-nr').textContent = st.nr;
  $('#vb-raum').textContent = st.raum;
  $('#vb-zurueck').disabled = aktuell === 0;
  $('#vb-weiter').disabled = aktuell === standorte.length - 1;
  $('#vb-bewegen').hidden = $('#bewegung').hidden;
  $('#vb-bewegen').classList.toggle('an', $('#bewegung').classList.contains('an'));
}

// ---------------------------------------------------------------------------
// 3D-Hausmodell (wird erst beim ersten Öffnen geladen)
// ---------------------------------------------------------------------------
let modell = null;

async function oeffneModell({ landung = false } = {}) {
  const ebene = $('#modell');
  ebene.hidden = false;
  requestAnimationFrame(() => ebene.classList.add('sichtbar'));
  $('#modell-titel').textContent = daten.projekt;
  $('#modell-unter').textContent = `3D-Hausmodell mit ${standorte.length} Aufnahmestandorten`;
  if (!modell) {
    const { Hausmodell } = await import('./modell.js?v=05ed44e6fd');
    let waende = null;
    try { waende = await (await fetch('data/waende.json')).json(); } catch { /* ohne Wände */ }
    modell = new Hausmodell($('#modell-flaeche'), {
      geschosse: daten.geschosse,
      standorte: standorte.map((s) => ({ ...s, plan: position(s) })),
      farbeVon: (s) => wohnung(s.wohnung).farbe,
      waende,
      beiAuswahl: async (id) => { await zeige(indexVon(id)); schliesseModell(); },
    });
    window.rundgang.modell = modell;
    baueModellGeschosse('alle');
    await modell.auftritt(landung ? null : standorte[aktuell].id);
  } else {
    modell.start();
    modell.markiere(standorte[aktuell].id);
    baueModellGeschosse(standorte[aktuell].geschoss);
    modell.zeigeGeschoss(standorte[aktuell].geschoss);
  }
}

function schliesseModell() {
  const ebene = $('#modell');
  ebene.classList.remove('sichtbar');
  setTimeout(() => { ebene.hidden = true; modell?.stop(); }, 450);
}

function baueModellGeschosse(aktiv) {
  const knoepfe = [{ id: 'alle', kurz: 'Ganzes Haus' }, ...daten.geschosse];
  $('#modell-geschosse').innerHTML = knoepfe.map((g) =>
    `<button class="modell-geschoss${g.id === aktiv ? ' aktiv' : ''}" data-geschoss="${g.id}">${esc(g.kurz)}</button>`).join('');
}

// ---------------------------------------------------------------------------
// Bedienung
// ---------------------------------------------------------------------------
function bindeBedienung() {
  $('#vorheriger').addEventListener('click', () => zeige(aktuell - 1));
  $('#modell-oeffnen').addEventListener('click', () => oeffneModell());
  $('#modell-schliessen').addEventListener('click', schliesseModell);
  $('#modell-geschosse').addEventListener('click', (e) => {
    const k = e.target.closest('.modell-geschoss');
    if (!k || !modell) return;
    baueModellGeschosse(k.dataset.geschoss);
    modell.zeigeGeschoss(k.dataset.geschoss);
  });
  $('#naechster').addEventListener('click', () => zeige(aktuell + 1));
  $('#zoom-rein').addEventListener('click', () => viewer.zoomIn(15));
  $('#zoom-raus').addEventListener('click', () => viewer.zoomOut(15));
  $('#bewegung').addEventListener('click', async () => {
    if (gyroskop.isEnabled()) { gyroskop.stop(); return; }
    try {
      await gyroskop.start('smooth');
    } catch {
      alert('Die Bewegungssteuerung wurde nicht erlaubt. Auf dem iPhone: Seite neu laden und beim Tippen auf „Bewegen“ den Zugriff auf Bewegung und Ausrichtung erlauben.');
    }
  });
  // Vollbild: Panorama füllt den ganzen Bildschirm, nur schwebende Knöpfe bleiben.
  // Wo der Browser echtes Vollbild erlaubt (Android, Desktop), wird es zusätzlich angefordert.
  $('#vollbild').addEventListener('click', () => setzeVollbild(!document.body.classList.contains('vollbild')));
  $('#vb-schliessen').addEventListener('click', () => setzeVollbild(false));
  $('#teilen').addEventListener('click', teileStandort);
  $('#vb-zurueck').addEventListener('click', () => zeige(aktuell - 1));
  $('#vb-weiter').addEventListener('click', () => zeige(aktuell + 1));
  $('#vb-bewegen').addEventListener('click', () => $('#bewegung').click());
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('vollbild') && !istInstalliert()) setzeVollbild(false);
  });
  $('#bauteile-knopf').addEventListener('click', () => {
    const offen = $('#bauteile').hidden;
    $('#bauteile').hidden = !offen;
    $('#bauteile-knopf').setAttribute('aria-expanded', String(offen));
  });

  $('#standort-liste').addEventListener('click', (e) => {
    const el = e.target.closest('.eintrag');
    if (el) zeige(indexVon(el.dataset.id));
  });
  for (const sel of ['#geschoss-auswahl', '#geschoss-auswahl-gross']) {
    $(sel).addEventListener('click', (e) => {
      const k = e.target.closest('.geschoss-knopf');
      if (!k) return;
      planGeschoss = k.dataset.geschoss;
      zeichnePlaene();
      baueRaumListe();
    });
  }
  bindePlan($('#plan-klein'));
  bindePlan($('#plan-gross-rahmen'));

  $('#plan-gross-oeffnen').addEventListener('click', () => { $('#plan-gross').hidden = false; passePlaeneAn(); });
  $('#plan-gross-schliessen').addEventListener('click', () => { $('#plan-gross').hidden = true; });
  $('#plan-gross').addEventListener('click', (e) => { if (e.target.id === 'plan-gross') $('#plan-gross').hidden = true; });

  document.querySelectorAll('.umschalter-knopf').forEach((k) => k.addEventListener('click', () => {
    ansicht = k.dataset.ansicht;
    document.querySelectorAll('.umschalter-knopf').forEach((x) => x.classList.toggle('aktiv', x === k));
    $('#standort-liste').hidden = ansicht !== 'raeume';
    $('#markierung-bereich').hidden = ansicht !== 'markierungen';
  }));

  $('#markierung-setzen').addEventListener('click', () => (setzModus ? beendeSetzModus() : starteSetzModus()));
  $('#setzen-abbrechen').addEventListener('click', beendeSetzModus);
  $('#markierung-formular').addEventListener('submit', markierungSpeichern);
  $('#markierung-abbrechen').addEventListener('click', schliesseMarkierungsDialog);
  $('#markierung-loeschen').addEventListener('click', markierungLoeschen);
  $('#markierung-suche').addEventListener('input', baueMarkierungsListe);
  $('#kategorie-filter').addEventListener('click', (e) => {
    const c = e.target.closest('.kat-chip');
    if (!c) return;
    if (gewerkFilter.has(c.dataset.kat)) gewerkFilter.delete(c.dataset.kat); else gewerkFilter.add(c.dataset.kat);
    baueMarkierungsListe();
  });
  $('#markierung-liste').addEventListener('click', (e) => {
    const el = e.target.closest('[data-markierung]');
    if (!el) return;
    const m = bearbeitung.markierungen.find((x) => x.id === el.dataset.markierung);
    zeige(indexVon(m.standort), { ziel: m });
  });

  $('#bearbeiten-schalter').addEventListener('change', (e) => {
    bearbeitenModus = e.target.checked;
    document.body.classList.toggle('bearbeiten', bearbeitenModus);
    $('#bearbeiten-hinweis').hidden = !bearbeitenModus;
    passePlaeneAn();
  });
  $('#speichern-knopf').addEventListener('click', alsDateiHerunterladen);

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (e.key === 'Escape') {
      if (setzModus) beendeSetzModus();
      else if (!$('#markierung-dialog').hidden) schliesseMarkierungsDialog();
      else { $('#plan-gross').hidden = true; $('#bauteile').hidden = true; }
    } else if (e.key === 'PageDown') { e.preventDefault(); zeige(aktuell + 1); }
    else if (e.key === 'PageUp') { e.preventDefault(); zeige(aktuell - 1); }
  });
  window.addEventListener('beforeunload', (e) => { if (ungespeichert) e.preventDefault(); });
}

start().catch((fehler) => {
  console.error(fehler);
  document.body.innerHTML = `<div style="padding:40px;font-size:16px;font-family:Bahnschrift,sans-serif">Der Rundgang konnte nicht geladen werden.<br><br>
    Bitte über <b>„Rundgang starten.cmd“</b> im Projektordner öffnen, nicht die HTML-Datei direkt.<br><br>
    <small>${esc(fehler.message)}</small></div>`;
});
