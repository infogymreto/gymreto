import { sb, $, esc, nl2br, fmtDate, fmtTime, fmtDateTime, MONTHS, toast, renderMonth } from './common.js?v=3';
import QRCode from 'https://esm.sh/qrcode@1.5.4';

let users = [];
let lastEntry = {};
let current = null;
let calY, calM, selDay, monthClasses = [];

// ---------- Acceso solo admin ----------
const { data: { user } } = await sb.auth.getUser();
const { data: prof } = user ? await sb.from('profiles').select('is_admin').eq('id', user.id).single() : { data: null };
if (!prof?.is_admin) {
  $('#denied').classList.remove('hidden');
} else {
  $('#panel').classList.remove('hidden');
  const now = new Date(); calY = now.getFullYear(); calM = now.getMonth(); selDay = now.getDate();
  loadUsers();
}

document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('hidden', t.id !== 'tab-' + b.dataset.tab));
  ({ users: loadUsers, classes: loadMonth, notices: loadNotices, content: loadContent, door: loadDoor })[b.dataset.tab]();
});

// ---------- Usuarios ----------
async function loadUsers() {
  const [{ data: u }, { data: e }] = await Promise.all([
    sb.from('profiles').select('*').order('created_at', { ascending: false }),
    sb.from('entries').select('user_id, created_at').order('created_at', { ascending: false }).limit(2000),
  ]);
  users = u || [];
  lastEntry = {};
  for (const x of e || []) lastEntry[x.user_id] ||= x.created_at;
  const today = new Date().toDateString();
  const todayCount = (e || []).filter(x => new Date(x.created_at).toDateString() === today).length;
  $('#stats').innerHTML = `
    <div class="card stat"><strong>${users.length}</strong><span>Usuarios</span></div>
    <div class="card stat"><strong>${todayCount}</strong><span>Entradas hoy</span></div>
    <div class="card stat"><strong>${users.filter(x => x.sessions <= 0).length}</strong><span>Sin sesiones</span></div>`;
  drawUsers();
}

$('#search').oninput = drawUsers;
function drawUsers() {
  const q = $('#search').value.toLowerCase().trim();
  const list = users.filter(u => !q || `${u.first_name} ${u.last_name} ${u.phone} ${u.email}`.toLowerCase().includes(q));
  $('#usersTable tbody').innerHTML = list.map(u => `<tr data-id="${u.id}">
    <td><b>${esc(u.first_name)} ${esc(u.last_name)}</b>${u.is_admin ? ' <span class="tag">jefe</span>' : ''}</td>
    <td><a href="tel:${esc(u.phone)}">${esc(u.phone)}</a></td>
    <td class="small">${esc(u.email)}</td>
    <td><span class="tag ${u.sessions <= 0 ? 'red' : u.sessions <= 2 ? 'amber' : 'green'}">${u.sessions}</span></td>
    <td class="small muted">${lastEntry[u.id] ? fmtDateTime(lastEntry[u.id]) : '—'}</td>
    <td><button class="btn small ghost">Ver</button></td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">Sin resultados</td></tr>';
  $('#usersTable tbody').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => openUser(tr.dataset.id));
}

async function openUser(id) {
  current = users.find(u => u.id === id);
  $('#uName').textContent = `${current.first_name} ${current.last_name}`;
  $('#uContact').textContent = `${current.phone} · ${current.email} · alta ${fmtDate(current.created_at)}`;
  $('#uSessions').textContent = current.sessions;
  const [{ data: ent }, { data: bk }] = await Promise.all([
    sb.from('entries').select('*').eq('user_id', id).order('created_at', { ascending: false }).limit(200),
    sb.from('bookings').select('classes(title, starts_at)').eq('user_id', id),
  ]);
  $('#uCount').textContent = ent?.length || 0;
  $('#uEntries').innerHTML = (ent || []).map(x => `<div class="item"><span>${fmtDateTime(x.created_at)}</span><span class="muted small">${esc(x.door)}</span></div>`).join('') || '<p class="muted">Todavía no ha entrado.</p>';
  const b = (bk || []).map(x => x.classes).filter(Boolean).sort((a, c) => new Date(c.starts_at) - new Date(a.starts_at));
  $('#uBookings').innerHTML = b.map(c => `<div class="item"><b>${esc(c.title)}</b><span class="muted small">${fmtDateTime(c.starts_at)}</span></div>`).join('') || '<p class="muted">Ninguna.</p>';
  $('#userDlg').showModal();
}
$('#closeDlg').onclick = () => $('#userDlg').close();

$('#addForm').onsubmit = async e => {
  e.preventDefault();
  const n = parseInt(new FormData(e.target).get('n'), 10);
  if (!n) return;
  const { data, error } = await sb.rpc('add_sessions', { p_user: current.id, p_amount: n });
  if (error) return toast(error.message, false);
  current.sessions = data;
  $('#uSessions').textContent = data;
  toast(n > 0 ? `+${n} sesiones` : `${n} sesiones`);
  drawUsers();
};

$('#msgUser').onclick = () => {
  $('#userDlg').close();
  document.querySelector('[data-tab=notices]').click();
  setTimeout(() => { $('#noticeTo').value = current.id; }, 300);
};

// ---------- Clases ----------
$('#prevM').onclick = () => { calM--; if (calM < 0) { calM = 11; calY--; } selDay = null; loadMonth(); };
$('#nextM').onclick = () => { calM++; if (calM > 11) { calM = 0; calY++; } selDay = null; loadMonth(); };

async function loadMonth() {
  $('#monthTitle').textContent = `${MONTHS[calM]} ${calY}`;
  const from = new Date(calY, calM, 1), to = new Date(calY, calM + 1, 1);
  const { data } = await sb.rpc('get_classes', { p_from: from.toISOString(), p_to: to.toISOString() });
  monthClasses = data || [];
  renderMonth($('#calendar'), calY, calM, monthClasses, selDay, d => { selDay = d; loadMonth(); });
  drawDay();
}

function drawDay() {
  if (!selDay) { $('#dayTitle').textContent = 'Elige un día'; $('#dayClasses').innerHTML = ''; return; }
  $('#dayTitle').textContent = new Date(calY, calM, selDay).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
  const list = monthClasses.filter(c => new Date(c.starts_at).getDate() === selDay);
  $('#dayClasses').innerHTML = list.map(c => `<div class="card class-item">
    <div><b>${esc(c.title)}</b> <span class="muted">${fmtTime(c.starts_at)} · ${c.duration_min} min</span>
    <div class="small muted">${c.booked}/${c.capacity} apuntados${c.coach ? ' · ' + esc(c.coach) : ''}</div>
    <div class="small attendees" id="att-${c.id}"></div></div>
    <div class="col"><button class="btn small ghost" data-att="${c.id}">Apuntados</button>
    <button class="btn small danger" data-del="${c.id}">Borrar</button></div></div>`).join('')
    || '<p class="muted">No hay clases este día.</p>';
  $('#dayClasses').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = '¿Seguro?'; return; }
    await sb.from('classes').delete().eq('id', +b.dataset.del);
    toast('Clase borrada'); loadMonth();
  });
  $('#dayClasses').querySelectorAll('[data-att]').forEach(b => b.onclick = async () => {
    const { data } = await sb.from('bookings').select('profiles(first_name,last_name,phone)').eq('class_id', +b.dataset.att);
    $('#att-' + b.dataset.att).innerHTML = (data || []).map(x => `${esc(x.profiles.first_name)} ${esc(x.profiles.last_name)} (${esc(x.profiles.phone)})`).join('<br>') || 'Nadie apuntado todavía.';
  });
}

$('#classForm').onsubmit = async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const start = new Date(`${f.get('date')}T${f.get('time')}`);
  const weeks = Math.max(1, +f.get('repeat') || 1);
  const rows = [];
  for (let i = 0; i < weeks; i++) {
    const d = new Date(start); d.setDate(d.getDate() + 7 * i);
    rows.push({ title: f.get('title').trim(), coach: f.get('coach').trim(), description: f.get('description').trim(),
      starts_at: d.toISOString(), duration_min: +f.get('duration') || 60, capacity: +f.get('capacity') || 20 });
  }
  const { error } = await sb.from('classes').insert(rows);
  if (error) return toast(error.message, false);
  toast(weeks > 1 ? `${weeks} clases creadas` : 'Clase creada');
  calY = start.getFullYear(); calM = start.getMonth(); selDay = start.getDate();
  e.target.reset();
  loadMonth();
};

// ---------- Avisos ----------
async function loadNotices() {
  if (!users.length) await loadUsers();
  const sel = $('#noticeTo'), keep = sel.value;
  sel.innerHTML = '<option value="">Todos los usuarios</option>' +
    users.map(u => `<option value="${u.id}">${esc(u.first_name)} ${esc(u.last_name)}</option>`).join('');
  sel.value = keep;
  const { data } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
  const name = id => { const u = users.find(x => x.id === id); return u ? `${u.first_name} ${u.last_name}` : ''; };
  $('#noticeList').innerHTML = (data || []).map(n => `<div class="card notice">
    ${n.image_url ? `<img src="${esc(n.image_url)}" alt="">` : ''}
    <b>${esc(n.title)}</b><p>${nl2br(n.body)}</p>
    <span class="muted small">${fmtDateTime(n.created_at)} · ${n.user_id ? 'Para ' + esc(name(n.user_id)) : 'Para todos'}</span>
    <button class="btn small danger" data-del="${n.id}">Borrar</button></div>`).join('') || '<p class="muted">Ninguno.</p>';
  $('#noticeList').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    await sb.from('notifications').delete().eq('id', +b.dataset.del); loadNotices();
  });
}

$('#noticeForm').onsubmit = async e => {
  e.preventDefault();
  const form = e.target, f = new FormData(form);
  const btn = form.querySelector('button'); btn.disabled = true;
  let image_url = null;
  const file = f.get('image');
  if (file && file.size) {
    const path = `${Date.now()}-${file.name.replace(/[^\w.]+/g, '_')}`;
    const { error } = await sb.storage.from('avisos').upload(path, file);
    if (error) { btn.disabled = false; return toast('Error subiendo la imagen', false); }
    image_url = sb.storage.from('avisos').getPublicUrl(path).data.publicUrl;
  }
  const { error } = await sb.from('notifications').insert({
    title: f.get('title').trim(), body: f.get('body').trim(), image_url, user_id: f.get('to') || null });
  btn.disabled = false;
  if (error) return toast(error.message, false);
  toast('Aviso enviado'); form.reset(); loadNotices();
};

// ---------- Contenido ----------
async function loadContent() {
  const { data } = await sb.from('pages').select('*');
  for (const p of data || []) {
    const f = document.querySelector(`[data-page="${p.slug}"]`);
    if (f) f.content.value = p.content;
  }
}
document.querySelectorAll('[data-page]').forEach(f => f.onsubmit = async e => {
  e.preventDefault();
  const { error } = await sb.from('pages').upsert({ slug: f.dataset.page, content: f.content.value, updated_at: new Date().toISOString() });
  toast(error ? error.message : 'Guardado', !error);
});

// ---------- Puerta ----------
const appUrl = new URL('index.html', location.href).href;
async function loadDoor() {
  const { data } = await sb.from('door_keys').select('*').order('created_at');
  $('#doorList').innerHTML = (data || []).map(d => {
    const link = new URL(`puerta.html#k=${d.key}`, location.href).href;
    return `<div class="item"><div><b>${esc(d.name)}</b><div class="small"><a href="${esc(link)}" target="_blank">Abrir lector</a> ·
      <button class="link" data-copy="${esc(link)}">Copiar enlace</button></div></div>
      <button class="btn small danger" data-del="${esc(d.key)}">Borrar</button></div>`;
  }).join('') || '<p class="muted">Todavía no hay lectores.</p>';
  $('#doorList').querySelectorAll('[data-copy]').forEach(b => b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy); toast('Enlace copiado'); });
  $('#doorList').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    await sb.from('door_keys').delete().eq('key', b.dataset.del); loadDoor();
  });
  $('#appUrl').href = appUrl; $('#appUrl').textContent = appUrl;
  QRCode.toCanvas($('#appQr'), appUrl, { width: 220, margin: 1 });
  const { data: ent } = await sb.from('entries').select('created_at, door, profiles(first_name,last_name)').order('created_at', { ascending: false }).limit(30);
  $('#lastEntries').innerHTML = (ent || []).map(x => `<div class="item"><b>${esc(x.profiles?.first_name)} ${esc(x.profiles?.last_name)}</b><span class="muted small">${fmtDateTime(x.created_at)} · ${esc(x.door)}</span></div>`).join('') || '<p class="muted">Sin entradas.</p>';
}
$('#doorForm').onsubmit = async e => {
  e.preventDefault();
  const key = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
  const { error } = await sb.from('door_keys').insert({ key, name: e.target.name.value.trim() });
  if (error) return toast(error.message, false);
  e.target.reset(); loadDoor();
};
