import { sb, $, esc, REASONS } from './common.js?v=13';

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
    await scanner.start({ facingMode: cfg.cam || 'environment' }, { fps: 10, qrbox: 260 }, onScan, () => {});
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
async function openDoor() {
  if (!cfg.relay) return;
  try { await fetch(cfg.relay, { method: 'GET', mode: 'no-cors' }); } catch (e) { console.warn('Relé no responde', e); }
}

// Ajustes
$('#settingsBtn').onclick = () => {
  $('#sName').value = cfg.name || ''; $('#sRelay').value = cfg.relay || ''; $('#sCam').value = cfg.cam || 'environment';
  $('#settings').showModal();
};
$('#settings').addEventListener('close', async () => {
  const v = $('#settings').returnValue;
  if (v === 'save') {
    Object.assign(cfg, { name: $('#sName').value.trim(), relay: $('#sRelay').value.trim(), cam: $('#sCam').value });
    localStorage.setItem('door_cfg', JSON.stringify(cfg));
    location.reload();
  } else if (v === 'forget') {
    localStorage.removeItem('door_key'); location.reload();
  }
});
