// Passwortabfrage der Online-Fassung. Leitet aus dem Passwort den Schlüssel ab,
// prüft ihn und übergibt ihn dem Service Worker, der dann alle Inhalte entschlüsselt.
const $ = (s) => document.querySelector(s);

async function dienst() {
  const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    const uebernommen = await Promise.race([
      new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', () => ok(true), { once: true })),
      new Promise((ok) => setTimeout(() => ok(false), 2000)),
    ]);
    if (!uebernommen) { location.reload(); await new Promise(() => {}); }
  }
  return reg;
}

function nachricht(daten) {
  return new Promise((ok) => {
    const kanal = new MessageChannel();
    kanal.port1.onmessage = (e) => ok(e.data);
    navigator.serviceWorker.controller.postMessage(daten, [kanal.port2]);
  });
}

async function schluesselAus(passwort, zugang) {
  const roh = await crypto.subtle.importKey('raw', new TextEncoder().encode(passwort), 'PBKDF2', false, ['deriveKey']);
  const salz = Uint8Array.from(atob(zugang.salz), (c) => c.charCodeAt(0));
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salz, iterations: zugang.iterationen, hash: 'SHA-256' },
    roh, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
  );
}

async function pruefe(schluessel, zugang) {
  const daten = Uint8Array.from(atob(zugang.pruefung), (c) => c.charCodeAt(0));
  try {
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: daten.slice(0, 12) }, schluessel, daten.slice(12));
    return true;
  } catch { return false; }
}

function zeigeAnmeldung(zugang) {
  return new Promise((fertig) => {
    const box = document.createElement('div');
    box.className = 'anmeldung';
    box.innerHTML = `
      <form class="anmeldung-karte">
        <h1>Baustellenrundgang</h1>
        <p>Dieser Rundgang ist geschützt. Bitte gib das Passwort ein.</p>
        <label>Passwort<input type="password" autocomplete="current-password" required autofocus></label>
        <p class="anmeldung-fehler" hidden>Das Passwort stimmt nicht.</p>
        <button class="knopf knopf-haupt" type="submit">Öffnen</button>
        <p class="anmeldung-klein">Dieses Gerät merkt sich die Anmeldung, bis du dich abmeldest.</p>
      </form>`;
    document.body.append(box);
    const formular = box.querySelector('form');
    formular.addEventListener('submit', async (e) => {
      e.preventDefault();
      const knopf = formular.querySelector('button');
      knopf.disabled = true; knopf.textContent = 'Wird geprüft …';
      const schluessel = await schluesselAus(formular.querySelector('input').value, zugang);
      if (await pruefe(schluessel, zugang)) {
        await nachricht({ typ: 'schluessel', schluessel });
        box.remove();
        fertig();
      } else {
        formular.querySelector('.anmeldung-fehler').hidden = false;
        knopf.disabled = false; knopf.textContent = 'Öffnen';
        formular.querySelector('input').select();
      }
    });
  });
}

async function start() {
  if (!('serviceWorker' in navigator) || !window.crypto?.subtle) {
    document.body.innerHTML = '<p style="padding:30px;font-family:sans-serif">Dieser Browser wird nicht unterstützt. Bitte einen aktuellen Chrome, Edge, Firefox oder Safari verwenden.</p>';
    return;
  }
  const zugang = await (await fetch('zugang.json', { cache: 'no-cache' })).json();
  await dienst();
  const angemeldet = await nachricht({ typ: 'status' });
  if (!angemeldet) await zeigeAnmeldung(zugang);
  window.rundgangAbmelden = async () => { await nachricht({ typ: 'abmelden' }); location.reload(); };
  await import('./app.js?v=800b0533ba');
}

start();
