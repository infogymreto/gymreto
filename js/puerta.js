import { sb, $, esc, REASONS, qrSig, watchUpdates } from './common.js?v=26';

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

// ---------- Modo sin conexión ----------
// El lector guarda la lista de clientes con sesiones (y la clave de su QR) y apunta las entradas
// para enviarlas cuando vuelva internet. Cada QR solo vale una vez y se descuentan las sesiones guardadas.
const ls = { get: k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
             set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
let roster = ls.get('door_roster') || { at: 0, users: [] };
let queue = ls.get('door_queue') || [];
const usedWins = new Set(ls.get('door_used') || []);

async function refreshRoster() {
  if (!KEY) return;
  try {
    const { data, error } = await sb.rpc('door_roster', { p_door_key: KEY });
    if (error || !Array.isArray(data)) throw error;
    // Las entradas aún sin enviar siguen descontadas en la lista nueva
    const pending = {};
    for (const q of queue) pending[q.u] = (pending[q.u] || 0) + 1;
    roster = { at: Date.now(), users: data.map(u => ({ ...u, s: Math.max(0, u.s - (pending[u.u] || 0)) })) };
    ls.set('door_roster', roster);
    setNet(true);
  } catch { setNet(false); }
}

async function syncQueue() {
  if (!queue.length || !KEY) return;
  const batch = queue.slice(0, 50);
  try {
    const { data, error } = await sb.rpc('door_sync', { p_door_key: KEY, p_items: batch });
    if (error || !data?.ok) throw error;
    queue = queue.slice(batch.length); ls.set('door_queue', queue);
    setNet(true);
    if (queue.length) syncQueue(); else refreshRoster();
  } catch { setNet(false); }
}

function setNet(online) {
  const el = $('#netState'); if (!el) return;
  el.className = 'net ' + (online ? 'on' : 'off');
  el.textContent = online ? (queue.length ? `Enviando ${queue.length}…` : 'En línea')
    : `Sin conexión · modo local${queue.length ? ` · ${queue.length} pendientes` : ''}`;
}

async function offlineCheck(token) {
  const p = token.split('.');
  if (p[0] !== 'GR1' || p.length !== 4) return { ok: false, reason: 'qr_no_valido' };
  const [, u, w, sig] = p, win = +w;
  if (roster.at && Date.now() - roster.at > 3 * 864e5) return { ok: false, reason: 'lista_caducada' };
  const user = roster.users.find(x => x.u === u);
  if (!user) return { ok: false, reason: 'sin_sesiones' };
  if (await qrSig(user.k, u, win) !== sig) return { ok: false, reason: 'qr_no_valido' };
  if (Math.abs(win - Math.floor(Date.now() / 10000)) > 3) return { ok: false, reason: 'qr_caducado' };
  if (usedWins.has(`${u}.${win}`)) return { ok: false, reason: 'qr_ya_usado', name: user.n };
  usedWins.add(`${u}.${win}`); ls.set('door_used', [...usedWins].slice(-500));
  if (user.l && Date.now() - new Date(user.l).getTime() < 120000) return { ok: true, again: true, name: user.n, remaining: user.s };
  if (user.v === true || user.v === 'vencido') return { ok: false, reason: 'cuota_vencida', name: user.n };
  if (user.v === 'sin_cuota') return { ok: false, reason: 'sin_cuota', name: user.n };
  if (user.s <= 0) return { ok: false, reason: 'sin_sesiones', name: user.n };
  user.s -= 1; user.l = new Date().toISOString(); ls.set('door_roster', roster);
  queue.push({ u, w: win, s: sig, t: Date.now() }); ls.set('door_queue', queue);
  setNet(false);
  return { ok: true, offline: true, name: user.n, remaining: user.s };
}

refreshRoster(); syncQueue();
setInterval(refreshRoster, 120000);
setInterval(syncQueue, 30000);
window.addEventListener('online', () => { syncQueue(); refreshRoster(); });

async function onScan(text) {
  const token = text.trim();
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 60000) recent.delete(k);
  if (busy || recent.has(token)) return;
  busy = true;
  recent.set(token, now);
  let data = null, error = null;
  try {
    ({ data, error } = await sb.rpc('validate_qr', { p_token: token, p_door_key: KEY }));
    if (!error) setNet(true);
  } catch (e) { error = e; }
  // Sin conexión con la base de datos: se comprueba con la lista guardada
  if (error || !data) data = await offlineCheck(token);
  else if (data.ok && token.startsWith('GR1.')) usedWins.add(token.split('.').slice(1, 3).join('.'));
  if (data.ok) {
    show(true, '¡Adelante! 😊', esc(data.name.split(' ')[0]));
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
    if (ok) { play(784, 0, 0.12); play(988, 0.11, 0.12); play(1319, 0.22, 0.35); } else { play(220, 0, 0.35); }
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

// Solo para pruebas automáticas
if (new URLSearchParams(location.search).has('selftest')) window.__scan = onScan;

watchUpdates(() => !busy);
