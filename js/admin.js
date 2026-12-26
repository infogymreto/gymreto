import { sb, $, esc, nl2br, fmtDate, fmtTime, fmtDateTime, MONTHS, toast, renderMonth, drawQR, testBases, watchUpdates } from './common.js?v=40';
import { drawOffer, loadStaff, loadWatch, loginOf, STAFF_DOMAIN } from './puestos.js?v=40';
import { showParq } from './parq.js?v=40';
import { initGestion, loadGestion, errText } from './gestion.js?v=40';

let users = [];
let current = null;
let calY, calM, selDay, monthClasses = [], focusCls = null;

// ---------- Acceso: el jefe o un puesto ----------
// Lo que puede hacer cada uno lo decide la base de datos; aquí solo se esconde lo que no puede usar.
const { data: { session } } = await sb.auth.getSession();
const { data: access, error: accessErr } = session ? await sb.rpc('panel_me') : { data: null };
const isBoss = access?.role === 'jefe', isStaff = access?.role === 'puesto';
const signOut = async () => { await sb.auth.signOut({ scope: 'local' }); location.reload(); };
if (!isBoss && !isStaff) {
  $('#login').classList.remove('hidden');
  if (accessErr) loginMsg('No hay conexión con el servidor. Recarga la página.');
  else if (access?.role === 'bloqueado') { await sb.auth.signOut({ scope: 'local' }); loginMsg('Tu acceso ya no está activo. Habla con el jefe.'); }
  else if (session) loginMsg('La cuenta abierta en este aparato es de cliente. Entra aquí con un usuario del panel.');
  drawKnown();
} else {
  document.body.classList.toggle('puesto', isStaff);
  $('#panel').classList.remove('hidden');
  $('#panelTitle').textContent = isBoss ? 'Panel del jefe' : access.name;
  $('#panelOut').onclick = async () => { await sb.rpc('panel_logout'); signOut(); };
  $('#goApp').onclick = () => sessionStorage.setItem('gr_app', '1');
  $('#goApp').classList.toggle('hidden', session.user.email.endsWith(STAFF_DOMAIN));
  rememberUser(isBoss ? 'Jefe' : access.name, session.user.email.endsWith(STAFF_DOMAIN) ? access.name : session.user.email);
  // Si el jefe bloquea el puesto o le cambia la contraseña, se cierra su panel
  if (isStaff) setInterval(async () => { const { data } = await sb.rpc('is_staff'); if (data === false) signOut(); }, 60000);
  const now = new Date(); calY = now.getFullYear(); calM = now.getMonth(); selDay = now.getDate();
  setTimeout(loadUsers, 0); // después de cargar todo el archivo
}

function loginMsg(t) { $('#loginMsg').textContent = t; $('#loginMsg').classList.remove('hidden'); }
// Usuarios que ya han entrado en este aparato: se eligen con un toque (la contraseña no se guarda)
function knownUsers() { try { return JSON.parse(localStorage.getItem('gr_panel_users')) || []; } catch { return []; } }
function rememberUser(name, user) {
  localStorage.setItem('gr_panel_users', JSON.stringify([{ name, user }, ...knownUsers().filter(k => k.user !== user)].slice(0, 8)));
}
function drawKnown() {
  $('#knownUsers').innerHTML = knownUsers().map((k, i) => `<button type="button" class="chip" data-i="${i}">${esc(k.name)}</button>`).join('');
  $('#knownUsers').querySelectorAll('button').forEach(b => b.onclick = () => {
    $('#panelLogin').user.value = knownUsers()[b.dataset.i].user; $('#panelLogin').password.focus();
  });
}
$('#panelLogin').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button.primary'), user = f.user.value.trim();
  b.disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: user.includes('@') ? user : loginOf(user) + STAFF_DOMAIN, password: f.password.value });
  if (!error) return location.reload();
  b.disabled = false; f.password.value = '';
  loginMsg(/banned/i.test(error.message) ? 'Tu acceso está bloqueado. Habla con el jefe.'
    : /invalid|credentials/i.test(error.message) ? 'Usuario o contraseña incorrectos.' : 'No se pudo entrar. Inténtalo otra vez en un momento.');
};

// ---------- Caja fuerte: el dinero se ve solo con el código ----------
const PIN_HASH = '7b9dfb0addc5e1b25924802ec62451f42bf034dc6f9e69283bc2ce020be6f40e';
let moneyOpen = false, moneyTimer = null;
async function askPin() {
  if (moneyOpen) return true;
  const dlg = $('#pinDlg'), inp = $('#pinInput');
  inp.value = ''; $('#pinErr').textContent = '';
  dlg.showModal(); setTimeout(() => inp.focus(), 50);
  return new Promise(resolve => {
    $('#pinForm').onsubmit = async e => {
      e.preventDefault();
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('gymreto:' + inp.value.trim()));
      const hex = [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
      if (hex !== PIN_HASH) { $('#pinErr').textContent = 'Código incorrecto'; inp.value = ''; inp.focus(); return; }
      moneyOpen = true; dlg.close(); resolve(true);
      // Se vuelve a cerrar sola a los 10 minutos sin usarla
      armLock();
    };
    $('#pinCancel').onclick = () => { dlg.close(); resolve(false); };
    dlg.oncancel = () => resolve(false);
  });
}
function armLock() { clearTimeout(moneyTimer); moneyTimer = setTimeout(lockMoney, 10 * 60000); }
function lockMoney() {
  moneyOpen = false;
  if (!$('#tab-gestion').classList.contains('hidden')) document.querySelector('[data-tab=users]').click();
  else drawStats();
}
const money = v => moneyOpen ? euro(v) : '<span class="safe">🔐 ••••</span>';

document.querySelectorAll('[data-tab]').forEach(b => b.onclick = async () => {
  if (b.dataset.tab === 'gestion' && !(await askPin())) return;
  document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('hidden', t.id !== 'tab-' + b.dataset.tab));
  ({ users: loadUsers, classes: loadMonth, gestion: loadGestion, notices: loadNotices, content: loadContent, door: loadDoor, staff: loadStaff, watch: loadWatch })[b.dataset.tab]();
});

// ---------- Usuarios ----------
const STATUS = {
  al_dia: ['Al día', 'green'], vence_pronto: ['Vence pronto', 'amber'],
  vencido: ['Vencido', 'red'], sin_cuota: ['Sin cuota', ''],
};
const todayStr = () => { const d = new Date(); return ymd(d); };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = s => new Date(s + 'T12:00');
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const addMonths = (s, n) => {
  const d = parse(s), day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return ymd(d);
};
const fd = s => s ? parse(s).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
const euro = n => (Number(n) || 0).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
const badge = (st, boss) => { const [t, c] = boss ? ['Sin límite', 'green'] : STATUS[st] || STATUS.sin_cuota; return `<span class="tag ${c}">${t}</span>`; };
// El jefe no tiene límites: cuenta siempre como al día, sin caducidad ni próximo pago
const withBoss = list => list.map(u => u.is_admin ? { ...u, sessions: Infinity, sessions_until: null, next_payment: null, pay_status: 'al_dia' } : u);
const sesTxt = n => n === Infinity ? '∞' : n;
let filter = '', kpi = {};
const members = () => users.filter(u => !u.is_admin);
function drawStats() {
  // Los contadores cuentan a todos los que salen en la lista (también al jefe)
  const n = f => f === '' ? users.length : f === 'sin_sesiones' ? users.filter(u => u.sessions <= 0).length : users.filter(u => u.pay_status === f).length;
  const k = kpi, venc = users.filter(u => u.pay_status === 'vencido');
  const porCobrar = venc.reduce((a, u) => a + (Number(u.fee) || 0), 0);
  const diff = k.cobradoAnt ? Math.round((k.cobradoMes - k.cobradoAnt) / k.cobradoAnt * 100) : null;
  const vsTxt = diff === null ? `mes pasado ${euro(k.cobradoAnt || 0)}` : `${diff >= 0 ? '▲' : '▼'} ${Math.abs(diff)}% vs mes pasado`;
  const altas = members().filter(u => (u.created_at || '').slice(0, 7) === todayStr().slice(0, 7)).length;
  const occ = k.plazas ? Math.round(k.apuntados / k.plazas * 100) : 0;
  $('#stats').innerHTML = `
    <button class="card stat money only-boss" data-money><strong>${money(k.cobradoMes || 0)}</strong><span>Cobrado este mes</span><em class="${!moneyOpen || diff === null ? '' : diff >= 0 ? 'up' : 'down'}">${moneyOpen ? vsTxt : 'Pulsa para ver'}</em></button>
    <button class="card stat red only-boss" ${moneyOpen ? 'data-f="vencido"' : 'data-money'}><strong>${money(porCobrar)}</strong><span>Por cobrar</span><em>${venc.length} cuota${venc.length === 1 ? '' : 's'} vencida${venc.length === 1 ? '' : 's'}</em></button>
    <div class="card stat"><strong>${k.entradasHoy || 0}</strong><span>Entradas hoy</span><em>${k.entradasSemana || 0} esta semana</em></div>
    <div class="card stat"><strong>${k.clasesHoy || 0}</strong><span>Clases hoy</span><em>${k.clasesHoy ? `${k.apuntados}/${k.plazas} plazas · ${occ}%` : 'sin clases'}</em></div>
    <div class="card stat green"><strong>${altas}</strong><span>Altas este mes</span><em>${members().length} miembros en total</em></div>
    <button class="card stat amber" data-f="vence_pronto"><strong>${k.caducan || 0}</strong><span>Bonos caducan (7 días)</span><em>${n('vence_pronto')} cuotas vencen pronto</em></button>`;
  $('#stats').querySelectorAll('[data-f]').forEach(b => b.onclick = () => setFilter(b.dataset.f));
  $('#stats').querySelectorAll('[data-money]').forEach(b => b.onclick = async () => { if (await askPin()) drawStats(); });
  const lock = $('#lockMoney'); if (lock) lock.classList.toggle('hidden', !moneyOpen);
  document.querySelectorAll('#filterChips [data-f]').forEach(b => {
    const label = { '': 'Todos', vencido: 'Vencidos', vence_pronto: 'Vence pronto', al_dia: 'Al día', sin_cuota: 'Sin cuota', sin_sesiones: 'Sin sesiones' }[b.dataset.f];
    b.innerHTML = `${label} <span class="count">${n(b.dataset.f)}</span>`;
  });
}
function setFilter(f) {
  filter = f;
  document.querySelectorAll('#filterChips [data-f]').forEach(x => x.classList.toggle('active', x.dataset.f === f));
  drawUsers();
}
// Se actualiza solo cada minuto mientras el panel está abierto
setInterval(() => { if (!document.hidden && !$('#tab-users').classList.contains('hidden') && !$('#userDlg').open) loadUsers(); }, 60000);

async function loadUsers() {
  const today = todayStr(), monthStart = today.slice(0, 8) + '01';
  const prev = new Date(today + 'T12:00'); prev.setDate(1); prev.setMonth(prev.getMonth() - 1);
  const prevStart = prev.toISOString().slice(0, 10);
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const monday = new Date(d0); monday.setDate(d0.getDate() - ((d0.getDay() + 6) % 7));
  const d1 = new Date(d0.getTime() + 864e5), in7 = new Date(d0.getTime() + 8 * 864e5);
  const [{ data: u, error }, { data: e }, { data: pays }, { data: cls }, { data: packs }] = await Promise.all([
    sb.rpc('admin_users'),
    sb.from('entries').select('created_at').gte('created_at', monday.toISOString()),
    sb.from('payments').select('amount, paid_on').gte('paid_on', prevStart),
    sb.rpc('get_classes', { p_from: d0.toISOString(), p_to: d1.toISOString() }),
    sb.from('session_packs').select('user_id, expires_on').gt('remaining', 0).gte('expires_on', today).lt('expires_on', in7.toISOString().slice(0, 10)),
  ]);
  if (error) return toast(error.message, false);
  users = withBoss(u || []);
  const bosses = new Set(users.filter(x => x.is_admin).map(x => x.id));
  const sum = l => l.reduce((a, p) => a + Number(p.amount), 0);
  kpi = {
    entradasHoy: (e || []).filter(x => new Date(x.created_at) >= d0).length,
    entradasSemana: (e || []).length,
    cobradoMes: sum((pays || []).filter(p => p.paid_on >= monthStart)),
    cobradoAnt: sum((pays || []).filter(p => p.paid_on < monthStart)),
    clasesHoy: (cls || []).length,
    apuntados: (cls || []).reduce((a, c) => a + (c.booked || 0), 0),
    plazas: (cls || []).reduce((a, c) => a + (c.capacity || 0), 0),
    caducan: new Set((packs || []).map(p => p.user_id).filter(id => !bosses.has(id))).size,
  };
  $('#actList').innerHTML = [...new Set(users.map(x => x.activity).filter(Boolean))].map(a => `<option>${esc(a)}</option>`).join('');
  drawUsers();
  loadGone();
}

// Clientes borrados: aviso cuando uno borra su propia cuenta (hasta que el jefe lo marca como visto) y lista completa
async function loadGone() {
  const { data, error } = await sb.from('deleted_accounts').select('*').order('created_at', { ascending: false }).limit(200);
  if (error) return;
  const news = data.filter(d => !d.seen);
  $('#goneBar').innerHTML = news.length ? `<div class="alert-item amber gone-item">
    <span>⚠️ ${news.length === 1 ? 'Un cliente ha borrado su cuenta' : `${news.length} clientes han borrado su cuenta`}: <b>${news.map(d => esc(d.name)).join(', ')}</b>. Sus pagos se conservan.</span>
    <button class="btn small ghost" id="goneOk" type="button">Entendido</button></div>` : '';
  $('#goneBar').classList.toggle('hidden', !news.length);
  if (news.length) $('#goneOk').onclick = async () => {
    const { error } = await sb.from('deleted_accounts').update({ seen: true }).in('id', news.map(d => d.id));
    if (error) return toast(error.message, false);
    loadGone();
  };
  $('#goneBox').classList.toggle('hidden', !data.length);
  $('#goneCount').textContent = data.length;
  $('#goneList').innerHTML = data.map(d => `<div class="item"><div><b>${esc(d.name)}</b> <span class="muted small">${esc(d.phone)}</span></div>
    <span class="muted small">${fmtDateTime(d.created_at)} · ${d.deleted_by === 'cliente' ? 'borró su cuenta' : 'borrado desde el panel'}</span></div>`).join('');
}

$('#search').oninput = drawUsers;
document.querySelectorAll('#filterChips [data-f]').forEach(b => b.onclick = () => setFilter(b.dataset.f));

function drawUsers() {
  drawStats();
  const q = $('#search').value.toLowerCase().trim();
  const order = { vencido: 0, vence_pronto: 1, al_dia: 2, sin_cuota: 3 };
  const list = users
    .filter(u => !q || `${u.first_name} ${u.last_name} ${u.phone} ${u.email} ${u.activity} ${u.group_days}`.toLowerCase().includes(q))
    .filter(u => !filter || (filter === 'sin_sesiones' ? u.sessions <= 0 : u.pay_status === filter))
    .sort((a, b) => (order[a.pay_status] - order[b.pay_status]) || `${a.first_name}${a.last_name}`.localeCompare(`${b.first_name}${b.last_name}`));
  $('#usersTable tbody').innerHTML = list.map(u => `<tr data-id="${u.id}">
    <td><b>${esc(u.first_name)} ${esc(u.last_name)}</b>${u.is_admin ? ' <span class="tag">jefe</span>' : ''}</td>
    <td><a href="tel:${esc(u.phone)}" onclick="event.stopPropagation()">${esc(u.phone)}</a></td>
    <td class="small">${esc(u.activity) || '—'}</td>
    <td>${u.fee ? euro(u.fee) : '—'}</td>
    <td><span class="tag ${u.sessions <= 0 ? 'red' : u.sessions <= 2 ? 'amber' : 'green'}">${sesTxt(u.sessions)}</span>
      ${u.sessions_until ? `<span class="small muted"> hasta ${fd(u.sessions_until)}</span>` : ''}</td>
    <td class="small">${fd(u.next_payment)}</td>
    <td>${badge(u.pay_status, u.is_admin)}</td></tr>`).join('')
    || '<tr><td colspan="7" class="muted">Sin resultados</td></tr>';
  $('#usersTable tbody').querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => openUser(tr.dataset.id));
}

async function openUser(id) {
  current = users.find(u => u.id === id);
  $('#uName').textContent = `${current.first_name} ${current.last_name}`;
  $('#uContact').textContent = `${current.phone} · ${current.email || 'sin correo'} · alta ${fmtDate(current.created_at)}`;
  // Formularios con valores por defecto
  const pf = $('#payForm'), base = current.next_payment || todayStr();
  pf.amount.value = current.fee || '';
  pf.method.value = ''; // hay que elegirlo cada vez: de él depende la factura de efectivo
  pf.paid_on.value = todayStr();
  pf.until.value = addMonths(base, 1);
  pf.from.value = current.next_payment && current.next_payment > todayStr() ? current.next_payment : todayStr();
  const af = $('#addForm'); af.from.value = todayStr(); af.dur.value = 'm1'; af.to.value = '';
  const mf = $('#memberForm');
  for (const k of ['activity', 'fee', 'notes']) mf[k].value = current[k] ?? '';
  $('#subForm').n.value = 1;
  payHint(); addHint();
  $('#delClientBox').classList.toggle('hidden', current.is_admin); // el jefe no se puede borrar
  askDelClient(false);
  $('#userDlg').dataset.client = current.id;
  if (isBoss) drawOffer(current);
  $('#sendAccess').classList.toggle('hidden', !current.email);
  $('#mailForm').classList.toggle('hidden', !!current.email);
  $('#mailForm').reset();
  renderUserHead();
  $('#userDlg').showModal();
  loadUserDetail();
  if (isBoss) showParq(id, () => current.id === id);
}

function renderUserHead() {
  $('#uSessions').textContent = sesTxt(current.sessions);
  $('#uSessionsUntil').textContent = current.sessions_until ? `hasta ${fd(current.sessions_until)}` : '';
  $('#uPay').innerHTML = badge(current.pay_status, current.is_admin);
  $('#uNext').textContent = current.is_admin ? 'sin cuota ni caducidad' : `${current.fee ? euro(current.fee) + ' · ' : ''}próximo pago ${fd(current.next_payment)}`;
}

async function refreshCurrent() {
  const { data } = await sb.rpc('admin_users');
  users = data ? withBoss(data) : users;
  current = users.find(u => u.id === current.id) || current;
  renderUserHead(); drawUsers(); loadUserDetail();
}

async function loadUserDetail() {
  const id = current.id;
  const [{ data: ent }, { data: bk }, { data: packs }, { data: pays }] = await Promise.all([
    sb.from('entries').select('*').eq('user_id', id).order('created_at', { ascending: false }).limit(200),
    sb.from('bookings').select('classes(title, starts_at)').eq('user_id', id),
    sb.from('session_packs').select('*').eq('user_id', id).order('expires_on', { ascending: false }),
    sb.from('payments').select('*').eq('user_id', id).order('paid_on', { ascending: false }),
  ]);
  const t = todayStr();
  $('#uPacks').innerHTML = (packs || []).map(p => {
    const st = p.expires_on < t ? ['Caducado', 'red'] : p.starts_on > t ? ['Empieza pronto', ''] : p.remaining <= 0 ? ['Gastado', ''] : ['Activo', 'green'];
    return `<div class="item"><div><b>${p.remaining}</b> de ${p.amount} sesiones <span class="tag ${st[1]}">${st[0]}</span>
      <div class="small muted">del ${fd(p.starts_on)} al ${fd(p.expires_on)}</div></div>
      <div class="row-btns"><button class="btn small ghost" data-minus="${p.id}" ${p.remaining <= 0 ? 'disabled' : ''}>Quitar 1</button>
      <button class="btn small danger" data-delpack="${p.id}">Borrar</button></div></div>`;
  }).join('') || '<p class="muted">Sin bonos. Añade sesiones arriba.</p>';
  $('#uPacks').querySelectorAll('[data-minus]').forEach(b => b.onclick = async () => {
    const p = packs.find(x => x.id == b.dataset.minus);
    await sb.from('session_packs').update({ remaining: Math.max(0, p.remaining - 1) }).eq('id', p.id);
    refreshCurrent();
  });
  $('#uPacks').querySelectorAll('[data-delpack]').forEach(b => b.onclick = async () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = '¿Seguro?'; return; }
    await sb.from('session_packs').delete().eq('id', +b.dataset.delpack);
    refreshCurrent();
  });
  $('#uPayments').innerHTML = (pays || []).map(p => `<div class="item"><div><b>${euro(p.amount)}</b>
      <span class="muted small">${esc(p.method || '')} · pagado el ${fd(p.paid_on)}${p.period_to ? ` · hasta ${fd(p.period_to)}` : ''}</span></div>
      <button class="btn small danger" data-delpay="${p.id}">Borrar</button></div>`).join('') || '<p class="muted">Sin pagos registrados.</p>';
  $('#uPayments').querySelectorAll('[data-delpay]').forEach(b => b.onclick = async () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = '¿Seguro?'; return; }
    const { error } = await sb.from('payments').delete().eq('id', +b.dataset.delpay);
    if (error) toast(errText(error), false);
    loadUserDetail();
  });
  $('#uCount').textContent = ent?.length || 0;
  $('#uEntries').innerHTML = (ent || []).map(x => `<div class="item"><div><span>${fmtDateTime(x.created_at)}</span> <span class="muted small">${esc(x.door)}</span></div>
    <div class="row-btns wrap"><button class="btn small danger" data-delentry="${x.id}">Borrar</button></div></div>`).join('') || '<p class="muted">Todavía no ha entrado.</p>';
  bindDelEntry($('#uEntries'), loadUserDetail, refreshCurrent);
  const b = (bk || []).map(x => x.classes).filter(Boolean).sort((a, c) => new Date(c.starts_at) - new Date(a.starts_at));
  $('#uBookings').innerHTML = b.map(c => `<div class="item"><b>${esc(c.title)}</b><span class="muted small">${fmtDateTime(c.starts_at)}</span></div>`).join('') || '<p class="muted">Ninguna.</p>';
}
$('#closeDlg').onclick = () => $('#userDlg').close();

// Botón "Borrar" de cada entrada (en la ficha y en Puerta): pregunta si se devuelve la sesión
function bindDelEntry(root, onCancel, onDone) {
  root.querySelectorAll('[data-delentry]').forEach(b => b.onclick = () => {
    const box = b.parentElement, entry = +b.dataset.delentry;
    box.innerHTML = `<button class="btn small danger" data-r="1">Borrar y devolver sesión</button>
      <button class="btn small danger" data-r="">Solo borrar</button><button class="btn small ghost" data-no>Cancelar</button>`;
    box.querySelector('[data-no]').onclick = onCancel;
    box.querySelectorAll('[data-r]').forEach(x => x.onclick = async () => {
      box.querySelectorAll('button').forEach(y => { y.disabled = true; });
      const refund = !!x.dataset.r;
      const { data, error } = await sb.rpc('admin_delete_entry', { p_entry: entry, p_refund: refund });
      if (error || !data?.ok) toast(error?.message || 'Esa entrada ya no existe', false);
      else if (refund && !data.refunded) toast('Entrada borrada, pero no hay ningún bono al que devolver la sesión', false);
      else toast(refund ? 'Entrada borrada y sesión devuelta' : 'Entrada borrada');
      onDone();
    });
  });
}

// ---------- Registrar un cliente a mano ----------
const NEW_ERRORS = {
  nombre_no_valido: 'Escribe el nombre y el apellido.', telefono_no_valido: 'Escribe un teléfono válido.',
  correo_no_valido: 'Ese correo no es válido.', correo_usado: 'Ya hay una cuenta con ese correo.',
  ya_tiene_correo: 'Este cliente ya tiene correo.',
};
// Correo con el enlace para elegir contraseña (el mismo que "He olvidado mi contraseña"); lleva a la app de cliente
async function sendAccess(email) {
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: new URL('./', location.href).href });
  return !error;
}
function newHint() {
  $('#newHint').textContent = $('#newForm').email.value.trim()
    ? 'Le llegará un correo con el enlace para elegir su contraseña y entrar en la app.'
    : 'Sin correo no podrá usar la app ni generar el QR para entrar. Puedes añadirlo después en su ficha.';
}
$('#newClient').onclick = () => {
  $('#newForm').reset(); $('#newErr').classList.add('hidden'); newHint();
  $('#newDlg').showModal(); $('#newForm').first.focus();
};
$('#newClose').onclick = () => $('#newDlg').close();
$('#newForm').addEventListener('input', newHint);
$('#newForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button'), email = f.email.value.trim().toLowerCase();
  b.disabled = true; b.textContent = 'Registrando…'; $('#newErr').classList.add('hidden');
  try {
    const { data, error } = await sb.rpc('admin_create_client', { p_first: f.first.value, p_last: f.last.value, p_phone: f.phone.value, p_email: email });
    if (error || !data?.ok) {
      $('#newErr').textContent = error?.message || NEW_ERRORS[data?.reason] || 'No se pudo registrar';
      if (data?.id && users.some(u => u.id === data.id)) {
        const o = document.createElement('button');
        o.type = 'button'; o.className = 'link'; o.textContent = 'Abrir su ficha';
        o.onclick = () => { $('#newDlg').close(); openUser(data.id); };
        $('#newErr').append(' ', o);
      }
      return $('#newErr').classList.remove('hidden');
    }
    const sent = email && await sendAccess(email);
    await loadUsers();
    $('#newDlg').close();
    // Se abre su ficha para registrar ya el pago y las sesiones
    if (users.some(u => u.id === data.id)) openUser(data.id);
    if (email && !sent) toast('Cliente registrado, pero el correo no salió. Pulsa «Enviarle el enlace de acceso» en un minuto.', false);
    else toast(email ? '✓ Cliente registrado. Le llega el correo para entrar' : '✓ Cliente registrado');
  } finally { b.disabled = false; b.textContent = 'Registrar'; }
};
$('#sendAccess').onclick = async e => {
  const b = e.currentTarget; b.disabled = true;
  const ok = await sendAccess(current.email);
  b.disabled = false;
  toast(ok ? `✓ Enlace enviado a ${current.email}` : 'No se pudo enviar. Espera un minuto y vuelve a intentarlo.', ok);
};
$('#mailForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button'), id = current.id, email = f.email.value.trim().toLowerCase();
  b.disabled = true;
  const { data, error } = await sb.rpc('admin_add_client_email', { p_user: id, p_email: email });
  if (error || !data?.ok) { b.disabled = false; return toast(error?.message || NEW_ERRORS[data?.reason] || 'No se pudo guardar', false); }
  const sent = await sendAccess(email);
  b.disabled = false;
  await loadUsers();
  $('#userDlg').close(); openUser(id);
  toast(sent ? '✓ Correo guardado. Le llega el enlace para entrar' : 'Correo guardado, pero el enlace no salió. Pulsa «Enviarle el enlace de acceso» en un minuto.', sent);
};

// Borrar cliente (sus pagos se conservan)
function askDelClient(on) {
  $('#delClientName').textContent = `${current.first_name} ${current.last_name}`;
  $('#delClient').classList.toggle('hidden', on);
  $('#delClientAsk').classList.toggle('hidden', !on);
}
$('#delClient').onclick = () => { askDelClient(true); $('#delClientAsk').scrollIntoView({ block: 'nearest' }); };
$('#delClientNo').onclick = () => askDelClient(false);
$('#delClientYes').onclick = async () => {
  const b = $('#delClientYes'); b.disabled = true;
  const { data, error } = await sb.rpc('admin_delete_client', { p_user: current.id });
  b.disabled = false;
  if (error || !data?.ok) return toast(error?.message || 'No se pudo borrar', false);
  $('#userDlg').close();
  toast('✓ Cliente borrado. Sus pagos se conservan');
  loadUsers();
};

// Registrar pago
function payHint() {
  const f = $('#payForm');
  $('#paySessionsRow').classList.toggle('hidden', !f.withSessions.checked);
  $('#payHint').textContent = f.until.value
    ? `Próximo pago: ${fd(f.until.value)}.` + (f.withSessions.checked && f.from.value
      ? ` Las ${f.sessions.value || 0} sesiones valen del ${fd(f.from.value)} al ${fd(addDays(f.until.value, -1))}.` : '')
    : '';
}
$('#payForm').addEventListener('input', payHint);
$('#payForm').onsubmit = e => {
  e.preventDefault();
  const f = e.target;
  saving(f, async () => {
    const { error } = await sb.rpc('record_payment', {
      p_user: current.id, p_amount: +f.amount.value || 0, p_paid_on: f.paid_on.value, p_period_to: f.until.value,
      p_sessions: f.withSessions.checked ? (+f.sessions.value || 0) : 0, p_sessions_from: f.from.value || f.paid_on.value, p_note: '', p_method: f.method.value,
    });
    return error?.message;
  }, 'Pago guardado');
};

// Bloquea el botón mientras guarda; si va bien, cierra la ficha y avisa
async function saving(form, fn, okMsg) {
  const b = form.querySelector('button:not([type=button])'), txt = b.textContent;
  b.disabled = true; b.textContent = 'Guardando…';
  try {
    const msg = await fn();
    if (msg) return toast(msg, false);
    $('#userDlg').close();
    toast('✓ ' + okMsg);
    loadUsers();
  } catch (e) { toast(e.message || 'No se pudo guardar', false); }
  finally { b.disabled = false; b.textContent = txt; }
}

// Añadir sesiones sueltas
function addTo() {
  const f = $('#addForm'), from = f.from.value;
  if (!from) return '';
  return { w1: addDays(from, 6), m1: addDays(addMonths(from, 1), -1), m2: addDays(addMonths(from, 2), -1),
    m3: addDays(addMonths(from, 3), -1), custom: f.to.value }[f.dur.value];
}
function addHint() {
  const f = $('#addForm'), to = addTo();
  $('#customTo').classList.toggle('hidden', f.dur.value !== 'custom');
  $('#addHint').textContent = to ? `Valen del ${fd(f.from.value)} al ${fd(to)}. Si no las usa, caducan.` : '';
}
$('#addForm').addEventListener('input', addHint);
$('#addForm').onsubmit = e => {
  e.preventDefault();
  const f = e.target, n = parseInt(f.n.value, 10), to = addTo();
  if (!n || n <= 0 || !to) return toast('Revisa el número y las fechas', false);
  saving(f, async () => {
    const { error } = await sb.rpc('add_sessions', { p_user: current.id, p_amount: n, p_from: f.from.value, p_to: to });
    return error && (error.message.includes('fechas') ? 'La fecha final es anterior a la inicial' : error.message);
  }, `+${n} sesiones añadidas`);
};

// Quitar sesiones: se descuentan de los bonos activos, primero del que caduca antes
$('#subForm').onsubmit = e => {
  e.preventDefault();
  const n = parseInt(e.target.n.value, 10);
  if (!n || n <= 0) return toast('Escribe cuántas sesiones quieres quitar', false);
  saving(e.target, async () => {
    const t = todayStr();
    const { data: packs, error } = await sb.from('session_packs').select('id, remaining').eq('user_id', current.id)
      .gt('remaining', 0).lte('starts_on', t).gte('expires_on', t).order('expires_on').order('id');
    if (error) return error.message;
    const total = packs.reduce((a, p) => a + p.remaining, 0);
    if (n > total) return `Solo tiene ${total} ${total === 1 ? 'sesión' : 'sesiones'} disponibles`;
    let left = n;
    for (const p of packs) {
      if (!left) break;
      const k = Math.min(left, p.remaining);
      // Solo se cambia si nadie la ha usado mientras tanto (por ejemplo, entrando por la puerta)
      const { data: ok, error } = await sb.from('session_packs').update({ remaining: p.remaining - k }).eq('id', p.id).eq('remaining', p.remaining).select('id');
      if (error || !ok.length) { refreshCurrent(); return `Se han quitado ${n - left} de ${n}. Revisa las sesiones y vuelve a intentarlo`; }
      left -= k;
    }
  }, n === 1 ? '1 sesión quitada' : `${n} sesiones quitadas`);
};

// Datos de la cuota
$('#memberForm').onsubmit = e => {
  e.preventDefault();
  const f = e.target;
  saving(f, async () => {
    const { error } = await sb.rpc('update_member', { p_user: current.id, p_activity: f.activity.value.trim(), p_fee: +f.fee.value || 0, p_notes: f.notes.value.trim() });
    return error?.message;
  }, 'Datos guardados');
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
  renderMonth($('#calendar'), calY, calM, monthClasses, selDay, (d, clsId) => { selDay = d; focusCls = clsId; loadMonth(); }, true);
  drawDay();
}

const pad = n => String(n).padStart(2, '0');
const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fdm = d => new Date(d).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });

// Avisa (en la app y por correo) a los apuntados de unas clases
async function notifyBooked(classIds, title, body) {
  if (!classIds.length) return 0;
  const { data } = await sb.from('bookings').select('user_id').in('class_id', classIds);
  const ids = [...new Set((data || []).map(x => x.user_id))];
  if (ids.length) await sb.from('notifications').insert(ids.map(user_id => ({ title, body, user_id })));
  return ids.length;
}

// Serie: clases con el mismo nombre y la misma hora, desde el día de esta clase en adelante (cualquier día de la semana)
async function sameSeries(c) {
  const d0 = new Date(c.starts_at), dayStart = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate());
  const { data } = await sb.from('classes').select('id, starts_at').eq('title', c.title).gte('starts_at', dayStart.toISOString()).order('starts_at');
  return (data || []).filter(x => localTime(new Date(x.starts_at)) === localTime(d0));
}
const WD = [['1', 'L'], ['2', 'M'], ['3', 'X'], ['4', 'J'], ['5', 'V'], ['6', 'S'], ['0', 'D']];

function drawDay() {
  if (!selDay) { $('#dayTitle').textContent = 'Elige un día'; $('#dayClasses').innerHTML = ''; return; }
  $('#dayTitle').textContent = new Date(calY, calM, selDay).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
  const list = monthClasses.filter(c => new Date(c.starts_at).getDate() === selDay);
  $('#dayClasses').innerHTML = list.map(c => { const d = new Date(c.starts_at); return `<div class="card class-item-wrap" data-id="${c.id}">
    <div class="class-item">
      <div><b>${esc(c.title)}</b> <span class="muted">${fmtTime(c.starts_at)} · ${c.duration_min} min</span>
      <div class="small muted">${c.booked}/${c.capacity} apuntados${c.coach ? ' · ' + esc(c.coach) : ''}</div>
      <div class="small attendees" id="att-${c.id}"></div></div>
      <div class="col"><button class="btn small primary" data-edit="${c.id}">✏️ Editar</button>
      <button class="btn small danger" data-del="${c.id}">Borrar</button></div>
    </div>
    <form class="form edit-form hidden" data-form="${c.id}">
      <h3>Editar clase</h3>
      <label>Nombre<input name="title" value="${esc(c.title)}" required></label>
      <div class="seg small-seg">
        <label><input type="radio" name="mode" value="one" checked><span>Solo esta clase</span></label>
        <label><input type="radio" name="mode" value="series"><span>Esta y las siguientes</span></label>
      </div>
      <div class="row2">
        <label class="only-one">Día<input type="date" name="date" value="${localDate(d)}" required></label>
        <label>Hora<input type="time" name="time" value="${localTime(d)}" required></label>
      </div>
      <div class="only-series hidden">
        <span class="muted small">Días de la semana de la serie</span>
        <div class="weekdays">${WD.map(([v, l]) => `<label><input type="checkbox" name="wd" value="${v}"><span>${l}</span></label>`).join('')}</div>
        <p class="muted small series-info"></p>
      </div>
      <div class="row2">
        <label>Duración (min)<input type="number" name="duration" value="${c.duration_min}" min="5"></label>
        <label>Plazas<input type="number" name="capacity" value="${c.capacity}" min="1"></label>
      </div>
      <label>Monitor<input name="coach" value="${esc(c.coach || '')}"></label>
      <label>Descripción<textarea name="description" rows="2">${esc(c.description || '')}</textarea></label>
      <label class="check"><input type="checkbox" name="notify" ${c.booked ? 'checked' : ''}> Avisar a los apuntados del cambio${c.booked ? ` (${c.booked})` : ''}</label>
      <p class="muted small">Las personas apuntadas siguen apuntadas. Si quitas un día de la semana, esas clases se borran y se avisa a sus apuntados.</p>
      <div class="row-btns"><button class="btn primary">Guardar cambios</button><button type="button" class="btn ghost" data-cancel="${c.id}">Cancelar</button></div>
    </form></div>`; }).join('')
    || '<p class="muted">No hay clases este día.</p>';

  // Editar
  $('#dayClasses').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
    const f = $(`[data-form="${b.dataset.edit}"]`); f.classList.toggle('hidden'); f.title.focus();
  });
  $('#dayClasses').querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => $(`[data-form="${b.dataset.cancel}"]`).classList.add('hidden'));
  // Cambiar entre "solo esta" y "serie"
  $('#dayClasses').querySelectorAll('[data-form]').forEach(f => {
    const c = list.find(x => x.id == f.dataset.form);
    f.querySelectorAll('[name=mode]').forEach(r => r.onchange = async () => {
      const series = f.mode.value === 'series';
      f.querySelector('.only-one').classList.toggle('hidden', series);
      f.date.required = !series;
      f.querySelector('.only-series').classList.toggle('hidden', !series);
      if (series && !f._series) {
        f._series = await sameSeries(c);
        const days = new Set(f._series.map(x => String(new Date(x.starts_at).getDay())));
        f.querySelectorAll('[name=wd]').forEach(x => { x.checked = days.has(x.value); });
        const last = f._series[f._series.length - 1];
        f.querySelector('.series-info').textContent = `La serie tiene ${f._series.length} clases, hasta el ${fdm(last.starts_at)}.`;
      }
    });
  });

  $('#dayClasses').querySelectorAll('[data-form]').forEach(f => f.onsubmit = async e => {
    e.preventDefault();
    const c = list.find(x => x.id == f.dataset.form);
    const series = f.mode.value === 'series';
    const oldStart = new Date(c.starts_at);
    const [hh, mm] = f.time.value.split(':').map(Number);
    const fields = { title: f.title.value.trim(), duration_min: +f.duration.value || 60, capacity: +f.capacity.value || 1,
      coach: f.coach.value.trim(), description: f.description.value.trim() };
    if (fields.capacity < c.booked && !confirmTwice(f, `Hay ${c.booked} apuntados y pones ${fields.capacity} plazas. Pulsa otra vez para guardar.`)) return;
    const btn = f.querySelector('button.primary'); btn.disabled = true;
    const at = d => { const x = new Date(d); x.setHours(hh, mm, 0, 0); return x; };
    let updated = 0, removed = [], added = 0, err = null, newStart;

    if (!series) {
      newStart = new Date(`${f.date.value}T${f.time.value}`);
      const { error } = await sb.from('classes').update({ ...fields, starts_at: newStart.toISOString() }).eq('id', c.id);
      err = error; updated = 1;
    } else {
      const all = f._series || await sameSeries(c);
      const newDays = [...f.querySelectorAll('[name=wd]:checked')].map(x => +x.value);
      if (!newDays.length) { btn.disabled = false; return toast('Marca al menos un día de la semana', false); }
      const oldDays = new Set(all.map(x => new Date(x.starts_at).getDay()));
      const keep = all.filter(x => newDays.includes(new Date(x.starts_at).getDay()));
      removed = all.filter(x => !newDays.includes(new Date(x.starts_at).getDay()));
      for (const t of keep) {
        const { error } = await sb.from('classes').update({ ...fields, starts_at: at(t.starts_at).toISOString() }).eq('id', t.id);
        if (error) { err = error; break; }
        updated++;
      }
      // Días nuevos: se crean clases hasta el final de la serie
      const lastDay = new Date(all[all.length - 1].starts_at);
      const rows = [];
      for (let d = new Date(oldStart.getFullYear(), oldStart.getMonth(), oldStart.getDate()); d <= lastDay; d.setDate(d.getDate() + 1)) {
        if (newDays.includes(d.getDay()) && !oldDays.has(d.getDay())) rows.push({ ...fields, starts_at: at(d).toISOString() });
      }
      if (!err && rows.length) { const { error } = await sb.from('classes').insert(rows); err = error; added = rows.length; }
      // Días quitados: avisar y borrar
      if (!err && removed.length) {
        if (f.notify.checked) await notifyBooked(removed.map(x => x.id), `Cambio de días: ${c.title}`,
          `La clase ${c.title} cambia de días. Tu reserva de un día que ya no tiene clase se ha anulado. Mira el calendario y apúntate en los nuevos días.`);
        const { error } = await sb.from('classes').delete().in('id', removed.map(x => x.id)); err = error;
      }
      newStart = at(keep[0]?.starts_at || oldStart);
      f._keepIds = keep.map(x => x.id);
    }
    btn.disabled = false;
    if (err) return toast(err.message, false);

    let avisados = 0;
    if (f.notify.checked) {
      const changes = [];
      if (fields.title !== c.title) changes.push(`ahora se llama ${fields.title}`);
      if (localTime(newStart) !== localTime(oldStart)) changes.push(`nueva hora: ${localTime(newStart)}`);
      if (!series && localDate(newStart) !== localDate(oldStart)) changes.push(`nuevo día: ${fdm(newStart)}`);
      if (fields.coach !== (c.coach || '') && fields.coach) changes.push(`monitor: ${fields.coach}`);
      if (fields.duration_min !== c.duration_min) changes.push(`duración: ${fields.duration_min} min`);
      if (changes.length) avisados = await notifyBooked(series ? f._keepIds : [c.id], `Cambio en la clase ${c.title}`,
        series ? `La clase ${c.title} ha cambiado desde el ${fdm(oldStart)}: ${changes.join(', ')}.`
               : `La clase ${c.title} del ${fdm(oldStart)} a las ${localTime(oldStart)} ha cambiado: ${changes.join(', ')}.`);
    }
    const parts = [`${updated} actualizada${updated === 1 ? '' : 's'}`];
    if (added) parts.push(`${added} nueva${added === 1 ? '' : 's'}`);
    if (removed.length) parts.push(`${removed.length} borrada${removed.length === 1 ? '' : 's'}`);
    toast(`Clases: ${parts.join(', ')}${avisados ? ` · avisados ${avisados}` : ''}`);
    calY = newStart.getFullYear(); calM = newStart.getMonth(); selDay = newStart.getDate();
    loadMonth();
  });

  // Borrar (avisa a los apuntados)
  $('#dayClasses').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    const c = list.find(x => x.id == b.dataset.del);
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = c.booked ? `¿Seguro? Se avisará a ${c.booked}` : '¿Seguro?'; return; }
    if (c.booked) await notifyBooked([c.id], `Clase cancelada: ${c.title}`,
      `La clase ${c.title} del ${fdm(c.starts_at)} a las ${fmtTime(c.starts_at)} se ha cancelado. Disculpa las molestias.`);
    await sb.from('classes').delete().eq('id', c.id);
    toast('Clase borrada'); loadMonth();
  });

  const showAtt = async id => {
    const box = $('#att-' + id);
    if (!box) return;
    const { data } = await sb.rpc('class_attendees', { p_class: id });
    box.innerHTML = (data || []).map((x, i) => `${i + 1}. ${esc(x.first_name)} ${esc(x.last_name)} <span class="muted">(${esc(x.phone)})</span>`).join('<br>') || 'Nadie apuntado todavía.';
  };
  // Al pulsar el día se abren las listas de apuntados
  list.forEach(c => showAtt(c.id));
  if (focusCls) {
    const el = $(`.class-item-wrap[data-id="${focusCls}"]`);
    if (el) { el.classList.add('focus'); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    focusCls = null;
  }
}

function confirmTwice(f, msg) {
  if (f.dataset.confirm === '1') { f.dataset.confirm = ''; return true; }
  f.dataset.confirm = '1'; toast(msg, false); return false;
}

// Fechas de las clases a crear: días marcados durante N semanas desde la fecha inicial
function classDates(f) {
  const dateV = f.date.value, timeV = f.time.value;
  if (!dateV || !timeV) return [];
  const start = new Date(`${dateV}T${timeV}`);
  const weeks = Math.max(1, +f.repeat.value || 1);
  let days = [...f.querySelectorAll('[name=wd]:checked')].map(x => +x.value);
  if (!days.length) days = [start.getDay()];
  const out = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start); d.setDate(d.getDate() + i);
    if (days.includes(d.getDay())) out.push(d);
  }
  return out;
}
function classHint() {
  const f = $('#classForm'), dates = classDates(f);
  if (!dates.length) return;
  const last = dates[dates.length - 1];
  $('#classHint').textContent = dates.length === 1
    ? `Se creará 1 clase el ${fdm(dates[0])}.`
    : `Se crearán ${dates.length} clases, del ${fdm(dates[0])} al ${fdm(last)}.`;
}
$('#classForm').addEventListener('input', classHint);
// Al elegir la fecha, marca su día de la semana si no hay ninguno marcado
$('#classForm').date.addEventListener('change', e => {
  const f = $('#classForm');
  if (!f.querySelector('[name=wd]:checked') && e.target.value) {
    const wd = new Date(e.target.value + 'T12:00').getDay();
    f.querySelector(`[name=wd][value="${wd}"]`).checked = true;
  }
  classHint();
});

$('#classForm').onsubmit = async e => {
  e.preventDefault();
  const form = e.target, f = new FormData(form);
  const dates = classDates(form);
  if (!dates.length) return toast('Elige día y hora', false);
  if (dates.length > 150) return toast('Son demasiadas clases de golpe (máx. 150)', false);
  const rows = dates.map(d => ({ title: f.get('title').trim(), coach: f.get('coach').trim(), description: f.get('description').trim(),
    starts_at: d.toISOString(), duration_min: +f.get('duration') || 60, capacity: +f.get('capacity') || 20 }));
  const { error } = await sb.from('classes').insert(rows);
  if (error) return toast(error.message, false);
  toast(rows.length > 1 ? `${rows.length} clases creadas` : 'Clase creada');
  const first = dates[0];
  calY = first.getFullYear(); calM = first.getMonth(); selDay = first.getDate();
  form.reset();
  $('#classHint').textContent = 'Marca los días (por ejemplo L, X y V) y cuántas semanas: se crean todas las clases de una vez.';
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
    b.disabled = true;
    const { error } = await sb.from('notifications').delete().eq('id', +b.dataset.del);
    if (error) { b.disabled = false; return toast(error.message, false); }
    toast('Aviso borrado'); loadNotices(); checkOldNotices();
  });
  const all = $('#delAllNotices'), newest = data?.[0]?.created_at;
  all.classList.toggle('hidden', !newest);
  all.disabled = false; all.dataset.confirm = ''; all.textContent = '🗑 Borrar todos';
  all.onclick = async () => {
    if (all.dataset.confirm !== '1') { all.dataset.confirm = '1'; all.textContent = '¿Seguro? Se borran todos'; return; }
    all.disabled = true;
    // Solo hasta el más nuevo que se ve en pantalla: uno que llegue justo ahora no se pierde
    const { error } = await sb.from('notifications').delete().lte('created_at', newest);
    if (error) { all.disabled = false; return toast(error.message, false); }
    toast('Avisos borrados'); loadNotices(); checkOldNotices();
  };
}

// Cada 24 h se propone borrar los avisos con más de un día. No se borra nada hasta que el jefe confirma.
const DAY = 864e5;
let cleanCutoff = null;
async function checkOldNotices() {
  if (+localStorage.getItem('gr_clean_snooze') > Date.now()) return $('#cleanBar').classList.add('hidden');
  const cutoff = new Date(Date.now() - DAY).toISOString();
  const { count, error } = await sb.from('notifications').select('id', { count: 'exact', head: true }).lt('created_at', cutoff);
  if (error) return;
  cleanCutoff = cutoff;
  $('#cleanText').textContent = count === 1 ? '🧹 Hay 1 aviso de hace más de 24 h. ¿Lo borro?' : `🧹 Hay ${count} avisos de hace más de 24 h. ¿Los borro?`;
  $('#cleanBar').classList.toggle('hidden', !count);
}
$('#cleanNo').onclick = () => {
  localStorage.setItem('gr_clean_snooze', Date.now() + DAY);
  $('#cleanBar').classList.add('hidden');
  toast('No se borra nada. Te lo pregunto mañana');
};
$('#cleanYes').onclick = async () => {
  const b = $('#cleanYes'); b.disabled = true;
  const { error } = await sb.from('notifications').delete().lt('created_at', cleanCutoff);
  b.disabled = false;
  if (error) return toast(error.message, false);
  $('#cleanBar').classList.add('hidden');
  toast('Avisos antiguos borrados');
  if (!$('#tab-notices').classList.contains('hidden')) loadNotices();
};
if (isBoss) {
  checkOldNotices();
  setInterval(() => { if (!document.hidden) checkOldNotices(); }, 5 * 60000);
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
  drawQR($('#appQr'), appUrl, 220);
  const { data: ent } = await sb.from('entries').select('id, created_at, door, profiles(first_name,last_name)').order('created_at', { ascending: false }).limit(30);
  $('#lastEntries').innerHTML = (ent || []).map(x => `<div class="item"><div><b>${esc(x.profiles?.first_name)} ${esc(x.profiles?.last_name)}</b>
    <div class="muted small">${fmtDateTime(x.created_at)} · ${esc(x.door)}</div></div>
    <div class="row-btns wrap"><button class="btn small danger" data-delentry="${x.id}">Borrar</button></div></div>`).join('') || '<p class="muted">Sin entradas.</p>';
  bindDelEntry($('#lastEntries'), loadDoor, loadDoor);
}
$('#doorForm').onsubmit = async e => {
  e.preventDefault();
  const key = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
  const { error } = await sb.from('door_keys').insert({ key, name: e.target.name.value.trim() });
  if (error) return toast(error.message, false);
  e.target.reset(); loadDoor();
};

$('#testConn').onclick = async () => {
  $('#connResult').innerHTML = '<p class="muted">Comprobando…</p>';
  const res = await testBases();
  $('#connResult').innerHTML = res.map(r => `<div class="item"><div><b>${r.main ? 'Directa (Supabase)' : 'Reserva'}</b>
    <div class="small muted">${esc(r.url)}</div></div>
    <span class="tag ${r.ok ? 'green' : 'red'}">${r.ok ? `OK · ${r.ms} ms` : 'Falla' + (r.status ? ` (${r.status})` : '')}</span></div>`).join('');
};

// ---------- Gestión (pagos, gastos y factura global: js/gestion.js) ----------
initGestion(askPin);
// Mientras se está usando, no se cierra
for (const ev of ['input', 'click']) $('#tab-gestion').addEventListener(ev, () => { if (moneyOpen) armLock(); });

$('#lockMoney').onclick = lockMoney;
watchUpdates(() => !document.querySelector('dialog[open]') && !document.activeElement?.matches('input,textarea,select'));
