import { sb, $, esc, nl2br, fmtDate, fmtTime, fmtDateTime, MONTHS, REASONS, toast, drawQR, qrSig, connection, watchUpdates, linkAuth } from './common.js?v=40';
import { bindParq, initParq, clearParq } from './parq.js?v=40';
import { initPush, stopPush } from './push.js?v=40';

let me = null;          // perfil
let calY, calM, selDay; // calendario
let monthClasses = [];
let qrTimer = null;

// ---------------- Acceso ----------------
document.querySelectorAll('[data-auth]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-auth]').forEach(x => x.classList.toggle('active', x === b));
  $('#loginForm').classList.toggle('hidden', b.dataset.auth !== 'login');
  $('#registerForm').classList.toggle('hidden', b.dataset.auth !== 'register');
  $('#authMsg').classList.add('hidden');
  $('#signupDone').classList.add('hidden');
  $('.tabs-inline').classList.remove('hidden');
});

function authMsg(html) { const m = $('#authMsg'); m.innerHTML = html; m.classList.remove('hidden'); }

$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = e.target.querySelector('[type=submit]');
  btn.disabled = true; btn.textContent = 'Entrando…';
  sessionStorage.removeItem('gr_app');
  $('#authMsg').classList.add('hidden');
  try {
    const { error } = await sb.auth.signInWithPassword({ email: f.get('email').trim(), password: f.get('password') });
    if (error) authMsg(/confirm/i.test(error.message)
      ? 'Confirma tu correo primero: revisa tu bandeja de entrada.'
      : 'Correo o contraseña incorrectos.');
  } catch (err) {
    authMsg('No hay conexión con el servidor. Inténtalo de nuevo.');
  } finally {
    btn.disabled = false; btn.textContent = 'Entrar';
  }
};

// Botón para ver / ocultar la contraseña
document.querySelectorAll('input[type=password]').forEach(inp => {
  const wrap = document.createElement('div'); wrap.className = 'pw-wrap';
  inp.parentNode.insertBefore(wrap, inp); wrap.appendChild(inp);
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'pw-eye'; b.textContent = '👁'; b.setAttribute('aria-label', 'Ver contraseña');
  b.onclick = () => { const show = inp.type === 'password'; inp.type = show ? 'text' : 'password'; b.textContent = show ? '🙈' : '👁'; };
  wrap.appendChild(b);
});

$('#registerForm').onsubmit = async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = e.target.querySelector('[type=submit]');
  btn.disabled = true; btn.textContent = 'Creando cuenta…';
  $('#authMsg').classList.add('hidden');
  const { data, error } = await sb.auth.signUp({
    email: f.get('email'),
    password: f.get('password'),
    options: {
      emailRedirectTo: location.origin + location.pathname,
      data: { first_name: f.get('first_name').trim(), last_name: f.get('last_name').trim(), phone: f.get('phone').trim() },
    },
  });
  btn.disabled = false; btn.textContent = 'Crear cuenta';
  if (error) {
    const m = /already|registered/i.test(error.message) ? 'Ese correo ya tiene cuenta. Ve a <b>Entrar</b> o pulsa "He olvidado mi contraseña".'
      : /password/i.test(error.message) ? 'La contraseña tiene que tener al menos 6 caracteres.' : esc(error.message);
    authMsg(m); $('#authMsg').scrollIntoView({ behavior: 'smooth', block: 'center' }); return;
  }
  // Supabase no da error si el correo ya tiene cuenta: devuelve un usuario sin identidades y no envía nada
  if (data.user && !data.user.identities?.length) {
    authMsg('Ese correo ya tiene cuenta (puede que la creara recepción). Ve a <b>Entrar</b>, escribe tu correo y pulsa "He olvidado mi contraseña" para elegir la tuya.');
    $('#authMsg').scrollIntoView({ behavior: 'smooth', block: 'center' }); return;
  }
  if (!data.session) showSignupDone(f.get('email').trim());
};

function showSignupDone(email) {
  $('#doneEmail').textContent = email;
  $('#signupDone').dataset.email = email;
  ['#registerForm', '#loginForm', '#authMsg', '.tabs-inline'].forEach(q => $(q).classList.add('hidden'));
  $('#signupDone').classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('#doneLogin').onclick = () => {
  $('#loginForm [name=email]').value = $('#signupDone').dataset.email || '';
  document.querySelector('[data-auth="login"]').click();
  $('#loginForm [name=password]').focus();
};
$('#doneResend').onclick = async e => {
  const b = e.currentTarget; b.disabled = true;
  const { error } = await sb.auth.resend({ type: 'signup', email: $('#signupDone').dataset.email,
    options: { emailRedirectTo: location.origin + location.pathname } });
  toast(error ? 'Espera un minuto y vuelve a intentarlo.' : 'Correo enviado otra vez.', !error);
  setTimeout(() => { b.disabled = false; }, 30000);
};

$('#forgot').onclick = async () => {
  const email = $('#loginForm [name=email]').value;
  if (!email) return authMsg('Escribe tu correo arriba y vuelve a pulsar.');
  await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  authMsg('Si el correo existe, te hemos enviado un enlace para cambiar la contraseña.');
};

$('#logout').onclick = async () => { await stopPush(); sb.auth.signOut(); };
bindParq();

// ---------------- Borrar mi cuenta ----------------
$('#delAccount').onclick = () => { $('#delWord').value = ''; $('#delYes').disabled = true; $('#delDlg').showModal(); };
$('#delClose').onclick = $('#delNo').onclick = () => $('#delDlg').close();
$('#delWord').oninput = e => { $('#delYes').disabled = e.target.value.trim().toUpperCase() !== 'BORRAR'; };
$('#delForm').onsubmit = async e => {
  e.preventDefault();
  const b = $('#delYes'); b.disabled = true; b.textContent = 'Borrando…';
  const { data, error } = await sb.rpc('delete_my_account');
  b.textContent = 'Borrar mi cuenta para siempre';
  if (error || !data?.ok) { b.disabled = false; return toast('No se pudo borrar la cuenta. Inténtalo de nuevo o pregunta en recepción.', false); }
  // Borra también lo que quedaba guardado en el móvil
  ['gr_me', 'gr_status_' + me.id, 'gr_secret_' + me.id].forEach(k => localStorage.removeItem(k));
  $('#delDlg').close();
  await stopPush();
  await sb.auth.signOut({ scope: 'local' }).catch(() => {});
  showAuth();
  authMsg('Tu cuenta se ha borrado. ¡Gracias por entrenar con nosotros!');
};

// (no se llama a Supabase dentro del callback directamente: setTimeout evita bloqueos)
// Con el enlace de la contraseña no se abre la app hasta que la elige: si no, la app taparía el formulario
let recovering = linkAuth.get('type') === 'recovery', askingPw = false;
sb.auth.onAuthStateChange((event, session) => setTimeout(async () => {
  if (event === 'PASSWORD_RECOVERY') recovering = true;
  if (recovering && session) {
    if (askingPw) return;
    askingPw = true;
    for (let done = false; !done;) {
      const { error } = await sb.auth.updateUser({ password: await askNewPassword() });
      done = !error;
      toast(error ? (/different/i.test(error.message) ? 'Elige una contraseña distinta de la anterior.' : 'No se pudo guardar. Prueba con otra contraseña de al menos 6 caracteres.') : 'Contraseña guardada', !error);
    }
    recovering = askingPw = false;
    ['#loginForm', '.tabs-inline'].forEach(q => $(q).classList.remove('hidden')); $('#authMsg').classList.add('hidden');
    return start();
  }
  if (event === 'INITIAL_SESSION' && !session && (recovering || linkAuth.get('error_code'))) {
    recovering = false; showAuth();
    return authMsg('El enlace ha caducado o ya se ha usado. Escribe tu correo arriba y pulsa "He olvidado mi contraseña" para recibir otro.');
  }
  if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') return;
  if (session || event === 'INITIAL_SESSION') start(); else showAuth();
}, 0));

function askNewPassword() {
  return new Promise(res => {
    ['#loginForm', '#registerForm', '.tabs-inline'].forEach(q => $(q).classList.add('hidden'));
    authMsg(`<form id="pwForm" class="form"><h3>Elige tu contraseña</h3><label>Nueva contraseña<input type="password" minlength="6" required autocomplete="new-password"></label><button class="btn primary">Guardar</button></form>`);
    $('#auth').classList.remove('hidden');
    $('#pwForm').onsubmit = e => { e.preventDefault(); res(e.target.querySelector('input').value); };
  });
}

function showAuth() {
  me = null;
  clearParq();
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  document.body.classList.remove('in-app');
}

// ---------------- App ----------------
const cacheGet = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const cacheSet = (k, v) => localStorage.setItem(k, JSON.stringify(v));

async function start() {
  // La sesión se lee del móvil: así la app abre aunque no haya conexión
  let session = null;
  try { ({ data: { session } } = await sb.auth.getSession()); } catch {}
  let user = session?.user;
  if (!user) {
    // Sin conexión no se puede renovar la sesión: se usa la guardada en el móvil
    const k = Object.keys(localStorage).find(k => /^sb-.*-auth-token$/.test(k));
    const stored = k && cacheGet(k);
    if (stored?.user && cacheGet('gr_me')?.id === stored.user.id) user = stored.user;
  }
  if (!user) return showAuth();
  if (user.email?.endsWith('@puesto.invalid')) return location.replace('admin.html'); // un puesto no es un cliente
  const [prof, staff] = await Promise.all([
    sb.from('profiles').select('*').eq('id', user.id).maybeSingle(), sb.rpc('is_staff').then(r => r.data === true, () => false)]);
  // Quien tiene un puesto entra directo al panel; desde allí puede volver a su app de cliente con el botón "App"
  if (staff && !sessionStorage.getItem('gr_app')) return location.replace('admin.html');
  let { data, error } = prof;
  if (error && cacheGet('gr_me')?.id === user.id) { data = cacheGet('gr_me'); error = null; showOffline(true); }
  else if (data) { cacheSet('gr_me', data); showOffline(false); }
  if (!error && !data) {
    await sb.rpc('ensure_profile');
    ({ data, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle());
  }
  me = data;
  if (!me) {
    showAuth();
    authMsg(`No se pudo cargar tu cuenta. ${error ? `Detalle: ${esc(error.code || '')} ${esc(error.message || '')}` : 'Inténtalo de nuevo.'}
      <br><button class="link" id="retryOut">Salir</button>`);
    $('#retryOut').onclick = () => sb.auth.signOut();
    return;
  }
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  document.body.classList.add('in-app');
  $('#userName').textContent = me.first_name;
  $('#adminLink').classList.toggle('hidden', !me.is_admin && !staff);
  $('#delAccount').classList.toggle('hidden', me.is_admin);
  loadHome();
  initParq(me);
  initPush(me.is_admin);
  const now = new Date(); calY = now.getFullYear(); calM = now.getMonth(); selDay = null;
}

let status = { sessions: 0 };
let clockOffset = 0;   // diferencia entre el reloj del móvil y el del servidor
async function refreshMe() {
  const key = 'gr_status_' + me.id;
  try {
    const [{ data, error }, { data: secret }] = await Promise.all([sb.rpc('my_status'), sb.rpc('my_qr_secret')]);
    if (error) throw error;
    status = data;
    if (data.server_now) clockOffset = data.server_now - Date.now();
    cacheSet(key, { ...data, clockOffset, savedAt: Date.now() });
    if (secret) cacheSet('gr_secret_' + me.id, secret);
    showOffline(false);
  } catch {
    const c = cacheGet(key);
    if (c) { status = c; clockOffset = c.clockOffset || 0; }
    showOffline(true);
  }
  renderSessions();
}

function showOffline(on) {
  $('#offlineBar')?.classList.toggle('hidden', !on);
}

// El jefe no tiene límites: ni sesiones, ni caducidad, ni cuota
const noLimit = () => !!me?.is_admin;

// Solo genera QR quien tiene cuota activa y sesiones (el jefe, siempre)
function qrBlock() {
  if (noLimit()) return '';
  if ((status.sessions || 0) <= 0) return REASONS.sin_sesiones;
  if (status.pay_status === 'vencido') return REASONS.cuota_vencida;
  if (status.pay_status === 'sin_cuota' || !status.pay_status) return REASONS.sin_cuota;
  return '';
}

function renderSessions() {
  if (noLimit()) {
    $('#sessionsLeft').textContent = '∞';
    $('#sessionsUntil').textContent = 'Sin límite';
    $('#alertBox').classList.add('hidden');
    $('#enterBtn').disabled = false;
    $('#enterMsg').textContent = '';
    return;
  }
  const n = status.sessions || 0;
  $('#sessionsLeft').textContent = n;
  $('#sessionsUntil').textContent = n > 0 && status.next_expiry
    ? `Válidas hasta el ${new Date(status.next_expiry + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })}` : '';
  // Avisos de caducidad y de cuota
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const days = d => d ? Math.round((new Date(d + 'T12:00') - today) / 864e5) : null;
  const dm = d => new Date(d + 'T12:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
  const alerts = [];
  const de = days(status.next_expiry);
  if (n > 0 && de === 0) alerts.push(['red', `⚠️ Tus ${n} sesiones caducan <b>hoy</b>. ¡Úsalas o renueva en recepción!`]);
  else if (n > 0 && de !== null && de <= 3) alerts.push(['amber', `⏳ Tus sesiones caducan el <b>${dm(status.next_expiry)}</b>.`]);
  if (status.pay_status === 'vencido') alerts.push(['red', '💶 Tu cuota está <b>vencida</b>. Pásate por recepción.']);
  else if (status.pay_status === 'vence_pronto') {
    const dp = days(status.next_payment);
    alerts.push(['amber', dp === 0 ? '💶 Tu cuota vence <b>hoy</b>.' : `💶 Tu cuota vence el <b>${dm(status.next_payment)}</b>.`]);
  }
  $('#alertBox').innerHTML = alerts.map(([c, t]) => `<div class="alert-item ${c}">${t}</div>`).join('');
  $('#alertBox').classList.toggle('hidden', !alerts.length);
  const blocked = qrBlock();
  $('#enterBtn').disabled = !!blocked;
  $('#enterMsg').textContent = blocked;
}

// Navegación
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('hidden', t.id !== 'tab-' + name));
  if (name === 'home') loadHome();
  if (name === 'clases') loadMonth();
  if (name === 'nutricion' || name === 'entreno') loadPage(name);
  window.scrollTo(0, 0);
}

// ---------------- Home ----------------
async function loadHome() {
  refreshMe();
  const now = new Date();
  const to = new Date(now.getTime() + 60 * 864e5);
  const [{ data: cls }, { data: notes }] = await Promise.all([
    sb.rpc('get_classes', { p_from: now.toISOString(), p_to: to.toISOString() }),
    sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(20),
  ]);
  const mine = (cls || []).filter(c => c.mine).slice(0, 5);
  $('#myClasses').innerHTML = mine.length
    ? mine.map(c => `<div class="item"><b>${esc(c.title)}</b><span class="muted">${fmtDateTime(c.starts_at)}</span></div>`).join('')
    : '<p class="muted">No estás apuntado a ninguna clase. Míralas en <a href="#" data-go="clases">Clases</a>.</p>';
  $('#myClasses [data-go]')?.addEventListener('click', e => { e.preventDefault(); showTab('clases'); });
  $('#notices').innerHTML = (notes || []).length
    ? notes.map(n => `<div class="card notice">
        ${n.image_url ? `<img src="${esc(n.image_url)}" alt="">` : ''}
        <b>${esc(n.title)}</b><p>${nl2br(n.body)}</p><span class="muted small">${fmtDate(n.created_at)}</span></div>`).join('')
    : '<p class="muted">Sin avisos por ahora.</p>';
}

$('#enterBtn').onclick = async () => {
  const secret = cacheGet('gr_secret_' + me.id);
  if (!secret) { await refreshMe(); }
  const sec = cacheGet('gr_secret_' + me.id);
  if (!sec) return toast('Conéctate a internet una vez para activar tu QR', false);
  const why = qrBlock();
  if (why) return toast(why, false);
  showQR(sec);
};

// QR firmado: cambia cada 10 segundos y se genera en el móvil, sin necesitar internet
async function showQR(secret) {
  clearInterval(qrTimer);
  $('#qrBox').classList.remove('hidden');
  $('#enterBtn').classList.add('hidden');
  const total = 20000, end = Date.now() + total;
  let lastWin = null;
  const tick = async () => {
    const left = end - Date.now();
    if (left <= 0) return hideQR();
    const win = Math.floor((Date.now() + clockOffset) / 10000);
    if (win !== lastWin) {
      lastWin = win;
      drawQR($('#qrCanvas'), `GR1.${me.id}.${win}.${await qrSig(secret, me.id, win)}`, 280);
    }
    $('#qrSecs').textContent = Math.ceil(left / 1000);
    $('#qrBar').style.width = (left / total * 100) + '%';
  };
  await tick();
  qrTimer = setInterval(tick, 200);
}

function hideQR() {
  clearInterval(qrTimer);
  const c = $('#qrCanvas'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
  $('#qrBox').classList.add('hidden');
  $('#enterBtn').classList.remove('hidden');
  refreshMe();
}

// ---------------- Clases ----------------
let classView = 'month';
$('#prevM').onclick = () => { calM--; if (calM < 0) { calM = 11; calY--; } selDay = null; loadMonth(); };
$('#nextM').onclick = () => { calM++; if (calM > 11) { calM = 0; calY++; } selDay = null; loadMonth(); };
document.querySelectorAll('#viewSeg [data-view]').forEach(b => b.onclick = () => {
  classView = b.dataset.view;
  document.querySelectorAll('#viewSeg [data-view]').forEach(x => x.classList.toggle('active', x === b));
  $('#viewMonth').classList.toggle('hidden', classView !== 'month');
  $('#viewList').classList.toggle('hidden', classView !== 'list');
  loadMonth();
});

async function loadMonth() {
  if (classView === 'list') return loadUpcoming();
  $('#monthTitle').textContent = `${MONTHS[calM]} ${calY}`;
  const from = new Date(calY, calM, 1), to = new Date(calY, calM + 1, 1);
  const { data } = await sb.rpc('get_classes', { p_from: from.toISOString(), p_to: to.toISOString() });
  monthClasses = data || [];
  // Si el día elegido no tiene clases, se elige el primer día con clases desde hoy
  if (!selDay) {
    const now = new Date();
    const next = monthClasses.find(c => new Date(c.starts_at) >= new Date(now.getFullYear(), now.getMonth(), now.getDate()));
    selDay = next ? new Date(next.starts_at).getDate() : (now.getMonth() === calM && now.getFullYear() === calY ? now.getDate() : 1);
  }
  drawMonth();
}

function drawMonth() {
  const first = new Date(calY, calM, 1), days = new Date(calY, calM + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7, today = new Date();
  const byDay = {};
  for (const c of monthClasses) (byDay[new Date(c.starts_at).getDate()] ||= []).push(c);
  let html = ['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(w => `<div class="wd">${w}</div>`).join('');
  for (let i = 0; i < offset; i++) html += '<div></div>';
  for (let d = 1; d <= days; d++) {
    const list = byDay[d] || [];
    const isToday = today.getFullYear() === calY && today.getMonth() === calM && today.getDate() === d;
    const past = new Date(calY, calM, d, 23, 59) < today;
    const mine = list.some(c => c.mine);
    const dots = list.slice(0, 3).map(c => `<i class="dot${c.mine ? ' mine' : ''}"></i>`).join('');
    html += `<button class="mday${isToday ? ' today' : ''}${d === selDay ? ' sel' : ''}${past ? ' past' : ''}${list.length ? ' has' : ''}${mine ? ' booked' : ''}" data-d="${d}">
      <span>${d}</span><div class="dots">${dots}</div></button>`;
  }
  $('#calendar').innerHTML = html;
  $('#calendar').querySelectorAll('.mday').forEach(b => b.onclick = () => { selDay = +b.dataset.d; drawMonth(); });
  const day = new Date(calY, calM, selDay);
  $('#dayTitle').textContent = cap(day.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }));
  const list = monthClasses.filter(c => new Date(c.starts_at).getDate() === selDay);
  $('#dayClasses').innerHTML = list.length ? list.map(classCard).join('') : '<div class="empty">No hay clases este día.</div>';
  bindCards($('#dayClasses'));
}

async function loadUpcoming() {
  const now = new Date(), to = new Date(now.getTime() + 30 * 864e5);
  const { data } = await sb.rpc('get_classes', { p_from: now.toISOString(), p_to: to.toISOString() });
  const groups = {};
  for (const c of data || []) (groups[new Date(c.starts_at).toDateString()] ||= []).push(c);
  $('#upcoming').innerHTML = Object.values(groups).map(list => `
    <h3 class="day-title">${cap(new Date(list[0].starts_at).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }))}</h3>
    ${list.map(classCard).join('')}`).join('') || '<div class="empty">No hay clases programadas en los próximos 30 días.</div>';
  bindCards($('#upcoming'));
}

// Una reserva se puede cancelar hasta 2 horas antes de la clase; el jefe, siempre (la base de datos también lo exige)
const CANCEL_MS = 2 * 3600e3;
const canCancel = start => noLimit() || new Date(start) - (Date.now() + clockOffset) >= CANCEL_MS;

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

function classCard(c) {
  const start = new Date(c.starts_at), end = new Date(start.getTime() + c.duration_min * 60000);
  const full = c.booked >= c.capacity, past = start < new Date();
  const action = past ? '<span class="state muted">Finalizada</span>'
    : c.mine ? `<span class="state ok">✓ Apuntado</span>${canCancel(start)
      ? `<button class="link small" data-cancel="${c.id}">Cancelar</button>`
      : '<span class="muted small">Ya no se puede cancelar</span>'}`
    : full ? '<span class="state full">Completa</span>'
    : !noLimit() && (status.sessions || 0) <= 0 ? `<button class="btn small locked" data-locked="sin_sesiones_clase">🔒 Sin sesiones</button>`
    : !noLimit() && status.valid_until && dayKey(start) > status.valid_until ? `<button class="btn small locked" data-locked="caducan_antes">🔒 Renovar</button>`
    : `<button class="btn small primary" data-book="${c.id}">Apuntarme</button>`;
  return `<div class="ccard${c.mine ? ' mine' : ''}${past ? ' past' : ''}${full && !c.mine ? ' full' : ''}">
    <div class="ctime"><b>${fmtTime(start)}</b><span>${fmtTime(end)}</span></div>
    <div class="cbody">
      <div class="ctitle">${esc(c.title)}</div>
      <div class="cmeta">${c.duration_min} min${c.coach ? ` · ${esc(c.coach)}` : ''}</div>
      ${c.description ? `<div class="cdesc">${nl2br(c.description)}</div>` : ''}
    </div>
    <div class="cact">${action}</div>
  </div>`;
}

// Fecha AAAA-MM-DD en hora de España
const dayKey = d => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });

function lockBanner() {
  const el = $('#lockBar'); if (!el) return;
  const locked = !noLimit() && (status.sessions || 0) <= 0;
  el.textContent = locked ? '🔒 ' + REASONS.sin_sesiones_clase : '';
  el.classList.toggle('hidden', !locked);
}

function bindCards(root) {
  lockBanner();
  root.querySelectorAll('[data-locked]').forEach(b => b.onclick = () => toast(REASONS[b.dataset.locked], false));
  root.querySelectorAll('[data-book]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    const { data, error } = await sb.rpc('book_class', { p_class: +b.dataset.book });
    if (error || !data?.ok) toast(REASONS[data?.reason === 'sin_sesiones' ? 'sin_sesiones_clase' : data?.reason] || 'No se pudo reservar', false);
    else toast('¡Apuntado!');
    await refreshMe();
    loadMonth();
  });
  root.querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = '¿Seguro?'; return; }
    b.disabled = true;
    const { data, error } = await sb.from('bookings').delete().eq('class_id', +b.dataset.cancel).eq('user_id', me.id).select('class_id');
    if (error) toast('No se pudo cancelar. Inténtalo de nuevo.', false);
    else if (!data.length) toast(REASONS.tarde_cancelar, false);
    else toast('Reserva cancelada');
    loadMonth();
  });
}

// ---------------- Nutrición / Entreno ----------------
async function loadPage(slug) {
  const { data } = await sb.from('pages').select('content').eq('slug', slug).maybeSingle();
  $('#page-' + slug).innerHTML = nl2br(data?.content || 'Próximamente.');
}

// Actualiza el contador cuando vuelve a la app
document.addEventListener('visibilitychange', () => { if (!document.hidden && me) refreshMe(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------------- Instalar la app ----------------
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installEvt = null;
const showInstall = hint => {
  if (standalone || localStorage.getItem('install_closed') === '1') return;
  if (hint) $('#installHint').textContent = hint;
  $('#installBar').classList.remove('hidden');
  document.body.classList.add('has-install');
};
const hideInstall = () => { $('#installBar').classList.add('hidden'); document.body.classList.remove('has-install'); };
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; showInstall(); });
window.addEventListener('appinstalled', () => { hideInstall(); ['#installChip', '#installLink'].forEach(q => $(q).classList.add('hidden')); toast('¡GymReto instalada!'); });
if (isIOS && !standalone) showInstall('Pulsa Instalar y te explicamos cómo en 3 pasos.');
// Botones fijos para instalar más tarde (si la app no está ya instalada)
if (!standalone) ['#installChip', '#installLink'].forEach(q => $(q).classList.remove('hidden'));
const doInstall = async () => {
  if (installEvt) {
    installEvt.prompt();
    const { outcome } = await installEvt.userChoice;
    installEvt = null;
    if (outcome === 'accepted') { hideInstall(); ['#installChip', '#installLink'].forEach(q => $(q).classList.add('hidden')); }
  } else if (isIOS) {
    $('#iosDlg').showModal();
  } else {
    toast('Abre el menú ⋮ del navegador y pulsa "Instalar app" o "Añadir a pantalla de inicio".');
  }
};
$('#installBtn').onclick = doInstall;
$('#installChip').onclick = doInstall;
$('#installLink').onclick = doInstall;
$('#iosClose').onclick = () => $('#iosDlg').close();
$('#installClose').onclick = () => { localStorage.setItem('install_closed', '1'); hideInstall(); };

watchUpdates(() => !document.querySelector('dialog[open]') && document.getElementById('qrBox').classList.contains('hidden') && !document.activeElement?.matches('input,textarea,select'));
