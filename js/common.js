import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js?v=10';

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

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
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = 'show ' + (ok ? 'ok' : 'err');
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = ''), 3000);
}

export const REASONS = {
  sin_sesiones: 'No te quedan sesiones. Pide más en recepción.',
  completa: 'La clase está completa.',
  ya_empezo: 'La clase ya ha empezado.',
  no_existe: 'La clase ya no existe.',
  qr_no_valido: 'QR no válido',
  qr_ya_usado: 'Este QR ya se ha usado',
  qr_caducado: 'QR caducado, genera uno nuevo',
  lector_no_autorizado: 'Lector no autorizado',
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
