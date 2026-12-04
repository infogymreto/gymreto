import { sb, $, esc, REASONS } from './common.js?v=17';

// La llave llega en el enlace (#k=...) y se guarda en este aparato
const m = location.hash.match(/k=([a-f0-9]+)/);
if (m) { localStorage.setItem('door_key', m[1]); history.replaceState(null, '', location.pathname); }
const KEY = localStorage.getItem('door_key');
const cfg = JSON.parse(localStorage.getItem('door_cfg') || '{}');

let scanner, busy = false, camOk = false;
const recent = new Map();          // QR ya leídos hace poco: no se vuelven a cobrar ni a mostrar en rojo
const RESULT_MS = 2200;            // tiempo que se ve el verde/rojo

if (!KEY) {
  $('#setup').classList.remove('hidden');
} else {
  $('#scanner').classList.remove('hidden');
  $('#doorName').textContent = cfg.name || 'Lector de puerta';
  document.body.classList.toggle('cam-front', (cfg.cam || 'user') === 'user');
  startCam();
  setInterval(tickClock, 1000); tickClock();
}

function tickClock() {
  const el = $('#clock'); if (el) el.textContent = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

async function startCam() {
  try {
    if (scanner) { try { await scanner.stop(); } catch {} try { scanner.clear(); } catch {} }
    $('#reader').innerHTML = '';
    scanner = new Html5Qrcode('reader', { verbose: false });
    await scanner.start({ facingMode: cfg.cam || 'user' },
      { fps: 15, qrbox: (w, h) => { const s = Math.floor(Math.min(w, h) * 0.75); return { width: s, height: s }; }, disableFlip: false },
      onScan, () => {});
    camOk = true;
    $('#camErr').classList.add('hidden');
  } catch (e) {
    camOk = false;
    $('#camErr').textContent = 'Cámara no disponible, reintentando… (' + (e?.message || e) + ')';
    $('#camErr').classList.remove('hidden');
    setTimeout(startCam, 5000);   // reintenta sola
  }
}

// Si la cámara se congela (pasa en algunas tablets tras horas), se reinicia
setInterval(() => {
  if (!KEY || busy) return;
  const v = document.querySelector('#reader video');
  if (camOk && (!v || v.paused || v.readyState < 2)) startCam();
}, 15000);

async function onScan(text) {
  const token = text.trim();
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 60000) recent.delete(k);
  if (busy || recent.has(token)) return;
  busy = true;
  recent.set(token, now);
  let data, error;
  try { ({ data, error } = await sb.rpc('validate_qr', { p_token: token, p_door_key: KEY })); }
  catch (e) { error = e; }
  if (error) { recent.delete(token); show(false, 'Sin conexión', 'Vuelve a enseñar el QR en unos segundos'); }
  else if (data.ok) {
    show(true, `¡Bienvenido, ${esc(data.name.split(' ')[0])}!`, `Te quedan <b>${data.remaining}</b> sesiones`);
    openDoor();
  } else {
    show(false, REASONS[data.reason] || 'Acceso denegado', data.name ? esc(data.name) : '');
  }
  setTimeout(() => { $('#result').classList.add('hidden'); busy = false; }, RESULT_MS);
}

let audio;
function beep(ok) {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const play = (f, t0, d) => { const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.25, audio.currentTime + t0); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + t0 + d);
      o.start(audio.currentTime + t0); o.stop(audio.currentTime + t0 + d); };
    if (ok) { play(880, 0, 0.12); play(1320, 0.13, 0.18); } else { play(220, 0, 0.35); }
  } catch {}
}
document.addEventListener('pointerdown', () => { try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch {} }, { once: true });

function show(ok, title, text) {
  $('#result').className = 'result ' + (ok ? 'ok' : 'err');
  $('#resIcon').textContent = ok ? '✓' : '✕';
  $('#resTitle').innerHTML = title;
  $('#resText').innerHTML = text;
  beep(ok);
  try { navigator.vibrate?.(ok ? 150 : [80, 60, 80]); } catch {}
}

// Recarga cada noche a las 4:00 para mantener la tablet fresca (y coger versiones nuevas)
setInterval(() => { const d = new Date(); if (d.getHours() === 4 && d.getMinutes() === 0 && !busy) location.reload(); }, 50000);
// Si vuelve internet tras un corte, se asegura de que la cámara siga activa
window.addEventListener('online', () => { if (!camOk) startCam(); });

// Abre la puerta llamando al relé (si está configurado)
async function openDoor(c = cfg) {
  try {
    if (c.server && c.device && c.key) {
      // Shelly Cloud: enciende el relé (pon "Auto OFF" de 2-3 s en la app de Shelly)
      await fetch(c.server.replace(/\/$/, '') + '/device/relay/control', { method: 'POST', mode: 'no-cors',
        body: new URLSearchParams({ id: c.device, auth_key: c.key, channel: '0', turn: 'on' }) });
    } else if (c.relay) {
      await fetch(c.relay, { method: 'GET', mode: 'no-cors' });
    }
  } catch (e) { console.warn('Relé no responde', e); }
}

// Ajustes
$('#settingsBtn').onclick = () => {
  $('#sName').value = cfg.name || ''; $('#sRelay').value = cfg.relay || ''; $('#sCam').value = cfg.cam || 'user';
  $('#sServer').value = cfg.server || ''; $('#sDevice').value = cfg.device || ''; $('#sKey').value = cfg.key || '';
  $('#settings').showModal();
};
$('#settings').addEventListener('close', async () => {
  const v = $('#settings').returnValue;
  if (v === 'save') {
    Object.assign(cfg, { name: $('#sName').value.trim(), relay: $('#sRelay').value.trim(), cam: $('#sCam').value,
      server: $('#sServer').value.trim(), device: $('#sDevice').value.trim(), key: $('#sKey').value.trim() });
    localStorage.setItem('door_cfg', JSON.stringify(cfg));
    location.reload();
  } else if (v === 'forget') {
    localStorage.removeItem('door_key'); location.reload();
  }
});

$('#sTest').onclick = async () => {
  await openDoor({ server: $('#sServer').value.trim(), device: $('#sDevice').value.trim(), key: $('#sKey').value.trim(), relay: $('#sRelay').value.trim() });
  $('#sTest').textContent = 'Orden enviada. ¿Se ha abierto?';
};
// Pantalla siempre encendida mientras el lector está abierto
async function keepAwake() { try { await navigator.wakeLock?.request('screen'); } catch {} }
keepAwake(); document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });
