import { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_FALLBACKS } from './config.js?v=38';
import qrcode from '../vendor/qrcode.mjs';

// ---------- Conexión con reserva ----------
// Si la conexión directa con la base de datos falla (por ejemplo, bloqueos durante el fútbol),
// se reintenta por las direcciones de reserva de config.js y se recuerda la que funciona.
const BASES = [SUPABASE_URL, ...(SUPABASE_FALLBACKS || [])].map(u => u.replace(/\/$/, ''));
let active = 0;
try {
  const saved = JSON.parse(localStorage.getItem('sb_base') || 'null');
  if (saved && saved.until > Date.now() && saved.i < BASES.length) active = saved.i;
} catch {}
export const connection = { offline: false, via: active };

async function fetchWithFallback(input, init = {}) {
  const url = typeof input === 'string' ? input : input.url;
  if (!url.startsWith(SUPABASE_URL)) return fetch(input, init);
  const path = url.slice(SUPABASE_URL.length);
  let lastErr;
  for (let n = 0; n < BASES.length; n++) {
    const i = (active + n) % BASES.length;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    init.signal?.addEventListener?.('abort', () => ctrl.abort());
    try {
      const res = await fetch(BASES[i] + path, { ...init, signal: ctrl.signal });
      clearTimeout(timer);
      if (i !== active) {
        active = i;
        localStorage.setItem('sb_base', JSON.stringify({ i, until: Date.now() + 15 * 60000 }));
      }
      connection.offline = false; connection.via = i;
      return res;
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
      if (init.signal?.aborted) throw e;
    }
  }
  connection.offline = true;
  throw lastErr;
}

// Comprueba cada camino a la base de datos (directo y reservas)
export async function testBases() {
  return Promise.all(BASES.map(async (b, i) => {
    const t0 = performance.now();
    try {
      const ctrl = new AbortController(); setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(b + '/auth/v1/health', { headers: { apikey: SUPABASE_ANON_KEY }, signal: ctrl.signal });
      return { url: b, main: i === 0, ok: r.ok, ms: Math.round(performance.now() - t0), status: r.status };
    } catch (e) { return { url: b, main: i === 0, ok: false, error: String(e.message || e) }; }
  }));
}

// Datos del enlace del correo (se leen antes de que Supabase los quite de la dirección)
export const linkAuth = new URLSearchParams(location.hash.slice(1));
export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { fetch: fetchWithFallback } });

// ---------- QR ----------
export function drawQR(canvas, text, size = 260) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), margin = 2, cell = Math.floor(size / (n + margin * 2));
  const px = cell * (n + margin * 2);
  canvas.width = px; canvas.height = px;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, px, px); ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
}

// Firma del QR (igual que qr_sig en la base de datos)
export async function qrSig(secret, uid, win) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${uid}.${win}`)));
  return [...sig].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
}

export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function nl2br(s) { return esc(s).replace(/\n/g, '<br>'); }

export const fmtDate = d => new Date(d).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
export const fmtTime = d => new Date(d).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
export const fmtDateTime = d => `${fmtDate(d)} · ${fmtTime(d)}`;

export const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
export const WEEKDAYS = ['L','M','X','J','V','S','D'];

export function toast(msg, ok = true) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; }
  // Si hay una ventana abierta, el aviso va dentro para que se vea encima
  const host = document.querySelector('dialog[open]') || document.body;
  if (t.parentNode !== host) host.appendChild(t);
  t.textContent = msg;
  t.className = 'show ' + (ok ? 'ok' : 'err');
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = ''), 3000);
}

export const REASONS = {
  sin_sesiones: 'No te quedan sesiones. Pide más en recepción.',
  cuota_vencida: 'Tu cuota está vencida. Pasa por recepción.',
  sin_cuota: 'No tienes una cuota activa. Pasa por recepción.',
  sin_sesiones_clase: 'No tienes sesiones activas. Pasa por recepción para renovar y podrás reservar.',
  caducan_antes: 'Tus sesiones caducan antes de esta clase. Renueva en recepción para reservarla.',
  max_reservas: 'Ya tienes tantas reservas como sesiones. Cuando uses alguna podrás reservar más.',
  completa: 'La clase está completa.',
  ya_empezo: 'La clase ya ha empezado.',
  tarde_cancelar: 'Solo se puede cancelar hasta 2 horas antes de la clase.',
  no_existe: 'La clase ya no existe.',
  qr_no_valido: 'QR no válido',
  qr_ya_usado: 'Este QR ya se ha usado',
  qr_caducado: 'QR caducado, genera uno nuevo',
  lector_no_autorizado: 'Lector no autorizado',
  lista_caducada: 'Sin conexión desde hace días. Pasa por recepción',
};

// Calendario mensual reutilizable. classes: [{starts_at,...}]
export function renderMonth(container, year, month, classes, selectedDay, onPick, admin = false) {
  const first = new Date(year, month, 1);
  const days = new Date(year, month + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7; // lunes primero
  const byDay = {};
  for (const c of classes) {
    const d = new Date(c.starts_at);
    if (d.getMonth() === month) (byDay[d.getDate()] ||= []).push(c);
  }
  const today = new Date();
  let html = WEEKDAYS.map(w => `<div class="wd">${w}</div>`).join('');
  for (let i = 0; i < offset; i++) html += '<div></div>';
  for (let d = 1; d <= days; d++) {
    const isToday = today.getFullYear() === year && today.getMonth() === month && today.getDate() === d;
    const list = (byDay[d] || []).sort((x, y) => new Date(x.starts_at) - new Date(y.starts_at));
    const shown = list.slice(0, 3).map(c => {
      const mine = !admin && c.mine, full = c.booked >= c.capacity;
      const count = admin ? `<span class="n${full ? ' full' : ''}">${c.booked}/${c.capacity}</span>`
        : full && !mine ? '<span class="n full">Completa</span>' : '';
      return `<span class="cls${mine ? ' mine' : ''}${!admin && full && !mine ? ' full' : ''}" data-cls="${c.id}" title="${esc(c.title)} ${fmtTime(c.starts_at)}${admin ? ` · ${c.booked} apuntados` : mine ? ' · Estás apuntado' : full ? ' · Completa' : ''}"><span class="t">${fmtTime(c.starts_at)}</span><span class="nm">${mine ? '✓ ' : ''}${esc(c.title)}</span>${count}</span>`;
    }).join('');
    html += `<button class="day${isToday ? ' today' : ''}${d === selectedDay ? ' sel' : ''}" data-d="${d}">
      <span class="num">${d}</span>${shown}${list.length > 3 ? `<span class="more">+${list.length - 3} más</span>` : ''}</button>`;
  }
  container.innerHTML = html;
  container.querySelectorAll('.day').forEach(b => b.onclick = e => {
    const cls = e.target.closest('[data-cls]');
    onPick(+b.dataset.d, cls ? +cls.dataset.cls : null);
  });
}

// ---------- Actualización automática ----------
// Si hay una versión nueva publicada, la página se recarga sola (o avisa si se está usando).
export function watchUpdates(canReload = () => true) {
  const current = document.querySelector('.ver')?.textContent?.trim();
  const check = async () => {
    try {
      const r = await fetch('version.txt?t=' + Date.now(), { cache: 'no-store' });
      const v = (await r.text()).trim();
      if (current && v && v !== current) {
        if (canReload()) location.reload();
        else if (!document.getElementById('updBar')) {
          const b = document.createElement('button'); b.id = 'updBar'; b.className = 'upd-bar';
          b.textContent = '🔄 Hay una versión nueva. Pulsa para actualizar'; b.onclick = () => location.reload();
          document.body.appendChild(b);
        }
      }
    } catch {}
  };
  setTimeout(check, 3000);
  setInterval(check, 5 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}
