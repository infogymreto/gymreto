import { sb, $, esc, REASONS } from './common.js?v=16';

// La llave llega en el enlace (#k=...) y se guarda en este aparato
const m = location.hash.match(/k=([a-f0-9]+)/);
if (m) { localStorage.setItem('door_key', m[1]); history.replaceState(null, '', location.pathname); }
const KEY = localStorage.getItem('door_key');
const cfg = JSON.parse(localStorage.getItem('door_cfg') || '{}');

let scanner, busy = false;

if (!KEY) {
  $('#setup').classList.remove('hidden');
} else {
  $('#scanner').classList.remove('hidden');
  $('#doorName').textContent = cfg.name || 'Lector de puerta';
  startCam();
}

async function startCam() {
  scanner = new Html5Qrcode('reader');
  try {
    await scanner.start({ facingMode: cfg.cam || 'user' }, { fps: 10, qrbox: 260 }, onScan, () => {});
  } catch (e) {
    $('#reader').innerHTML = `<div class="card msg">No se puede usar la cámara: ${esc(e?.message || e)}</div>`;
  }
}

async function onScan(text) {
  if (busy) return;
  busy = true;
  const { data, error } = await sb.rpc('validate_qr', { p_token: text.trim(), p_door_key: KEY });
  if (error) show(false, 'Error de conexión', 'Inténtalo de nuevo');
  else if (data.ok) {
    show(true, `¡Bienvenido, ${data.name.split(' ')[0]}!`, `Te quedan ${data.remaining} sesiones`);
    openDoor();
  } else {
    show(false, REASONS[data.reason] || 'Acceso denegado', data.name ? esc(data.name) : '');
  }
  setTimeout(() => { $('#result').classList.add('hidden'); busy = false; }, 3000);
}

function show(ok, title, text) {
  $('#result').className = 'result ' + (ok ? 'ok' : 'err');
  $('#resIcon').textContent = ok ? '✓' : '✕';
  $('#resTitle').textContent = title;
  $('#resText').innerHTML = text;
  try { navigator.vibrate?.(ok ? 150 : [80, 60, 80]); } catch {}
}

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
