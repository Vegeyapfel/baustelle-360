// Service Worker der Online-Fassung: entschlüsselt Fotos, Pläne und Daten im Browser.
// Auf dem Server liegen nur AES-256-GCM-verschlüsselte Dateien (12 Byte IV + Chiffretext + Tag).
const GESCHUETZT = /\/(data|plaene|tiles)\//;
const DB = 'rundgang-zugang';
let schluessel = null;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('message', (e) => {
  const antwort = (wert) => e.ports[0]?.postMessage(wert);
  const { typ } = e.data || {};
  if (typ === 'schluessel') {
    schluessel = e.data.schluessel;
    speichern(schluessel).then(() => antwort(true), () => antwort(true));
  } else if (typ === 'status') {
    laden().then((k) => { schluessel = k; antwort(!!k); }, () => antwort(false));
  } else if (typ === 'abmelden') {
    schluessel = null;
    speichern(null).then(() => antwort(true), () => antwort(true));
  }
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || !GESCHUETZT.test(url.pathname)) return;
  e.respondWith(entschluesseln(url));
});

async function entschluesseln(url) {
  if (!schluessel) schluessel = await laden().catch(() => null);
  if (!schluessel) return new Response('Gesperrt', { status: 401 });
  const antwort = await fetch(url.href);
  if (!antwort.ok) return antwort;
  const daten = await antwort.arrayBuffer();
  try {
    const klar = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: daten.slice(0, 12) }, schluessel, daten.slice(12));
    return new Response(klar, { headers: { 'Content-Type': inhaltstyp(url.pathname), 'Cache-Control': 'no-store' } });
  } catch {
    return new Response('Entschlüsselung fehlgeschlagen', { status: 403 });
  }
}

function inhaltstyp(pfad) {
  if (pfad.endsWith('.json')) return 'application/json; charset=utf-8';
  if (pfad.endsWith('.png')) return 'image/png';
  return 'image/jpeg';
}

// Den (nicht auslesbaren) Schlüssel geräteintern in IndexedDB merken
function db() {
  return new Promise((ok, fehler) => {
    const anfrage = indexedDB.open(DB, 1);
    anfrage.onupgradeneeded = () => anfrage.result.createObjectStore('k');
    anfrage.onsuccess = () => ok(anfrage.result);
    anfrage.onerror = () => fehler(anfrage.error);
  });
}
async function speichern(wert) {
  const d = await db();
  await new Promise((ok, fehler) => {
    const t = d.transaction('k', 'readwrite');
    if (wert) t.objectStore('k').put(wert, 'schluessel'); else t.objectStore('k').delete('schluessel');
    t.oncomplete = ok; t.onerror = () => fehler(t.error);
  });
}
async function laden() {
  const d = await db();
  return new Promise((ok, fehler) => {
    const anfrage = d.transaction('k').objectStore('k').get('schluessel');
    anfrage.onsuccess = () => ok(anfrage.result || null);
    anfrage.onerror = () => fehler(anfrage.error);
  });
}
