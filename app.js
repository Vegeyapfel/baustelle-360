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
    defaultZoomLvl: 10,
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
    if (marker.data?.ziel) { zeige(indexVon(marker.data.ziel), { blickVon: standorte[aktuell] }); return; }
    if (!kannSpeichern) return;
    const m = bearbeitung.markierungen.find((x) => x.id === marker.id);
    if (m) oeffneMarkierungsDialog({ neu: false, markierung: { ...m } });
  });
}

async function zeige(index, { ziel = null, blickVon = null } = {}) {
  if (index < 0 || index >= standorte.length) return;
  const wechsel = index !== aktuell;
  const vorher = standorte[aktuell];
  aktuell = index;
  planGeschoss = standorte[index].geschoss;
  aktualisiere();
  if (wechsel) {
    // Blickrichtung im Plan beibehalten, wenn beide Bilder ausgerichtet sind
    let blick;
    const altOffset = ausrichtung(vorher);
    const neuOffset = ausrichtung(standorte[index]);
    if (ziel) blick = { yaw: ziel.yaw, pitch: ziel.pitch };
    else if (altOffset !== null && neuOffset !== null) {
      const planRichtung = blickVon
        ? planWinkel(position(blickVon), position(standorte[index]))
        : viewer.getPosition().yaw - altOffset;
      blick = { yaw: normWinkel(neuOffset + planRichtung), pitch: 0 };
    }
    markers.clearMarkers();
    await viewer.setPanorama(panorama(standorte[index]), {
      transition: { speed: 400, rotation: false },
      showLoader: false,
      position: blick,
      zoom: ziel ? 55 : undefined,
    });
    setzeMarkierungen();
  } else if (ziel) {
    viewer.animate({ yaw: ziel.yaw, pitch: ziel.pitch, zoom: 55, speed: 700 });
  }
}

// Nachbarn, zu denen man aus dem aktuellen Bild direkt springen kann
function nachbarn(st) {
  const i = indexVon(st.id);
  return standorte.filter((s, j) => s.id !== st.id && s.geschoss === st.geschoss
    && (s.wohnung === st.wohnung || Math.abs(j - i) === 1));
}

function wegpunkte(st) {
  const offset = ausrichtung(st);
  if (offset === null) return [];
  const von = position(st);
  const i = indexVon(st.id);
  // Kandidaten: Reihenfolge-Nachbarn zuerst, dann nach Entfernung; höchstens 5,
  // keine zwei in fast gleicher Richtung (sonst überdecken sich die Schilder)
  const kandidaten = nachbarn(st)
    .map((n) => ({ n, abstand: planAbstand(von, position(n)), winkel: planWinkel(von, position(n)), folge: Math.abs(indexVon(n.id) - i) === 1 }))
    .filter((k) => k.folge || k.abstand < 7)
    .sort((a, b) => (b.folge - a.folge) || (a.abstand - b.abstand));
  const gewaehlt = [];
  for (const k of kandidaten) {
    if (gewaehlt.length >= 5) break;
    if (gewaehlt.some((g) => Math.abs(normWinkel(g.winkel - k.winkel)) < 0.26)) continue;
    gewaehlt.push(k);
  }
  return gewaehlt.map(({ n, abstand: roh }) => {
    const nach = position(n);
    const abstand = Math.max(0.6, roh);
    return {
      id: `nav-${n.id}`,
      position: { yaw: normWinkel(offset + planWinkel(von, nach)), pitch: -Math.min(0.85, Math.max(0.16, Math.atan(1.35 / abstand))) },
      html: `<div class="wegpunkt"><span class="wegpunkt-nr">${n.nr}</span><span class="wegpunkt-text">${esc(kurzRaum(n))}</span></div>`,
      size: { width: 160, height: 40 },
      anchor: 'center center',
      zIndex: 5,
      data: { ziel: n.id },
    };
  });
}

const kurzRaum = (st) => st.raum.replace(/^\d+\.\d+\s*/, '').split(' / ')[0].split(' – ')[0].replace(/\s*\(.*\)$/, '');

function setzeMarkierungen() {
  const st = standorte[aktuell];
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
// Bedienung
// ---------------------------------------------------------------------------
function bindeBedienung() {
  $('#vorheriger').addEventListener('click', () => zeige(aktuell - 1));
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
  if (!document.fullscreenEnabled) $('#vollbild').hidden = true; // z. B. iPhone: kein Vollbild für Webseiten
  $('#vollbild').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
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
