import { sb, $, esc, nl2br, fmtDate, fmtTime, fmtDateTime, MONTHS, REASONS, toast, renderMonth } from './common.js?v=12';
import QRCode from 'https://esm.sh/qrcode@1.5.4';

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
});

function authMsg(html) { const m = $('#authMsg'); m.innerHTML = html; m.classList.remove('hidden'); }

$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const btn = e.target.querySelector('[type=submit]');
  btn.disabled = true; btn.textContent = 'Entrando…';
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
  const { data, error } = await sb.auth.signUp({
    email: f.get('email'),
    password: f.get('password'),
    options: {
      emailRedirectTo: location.origin + location.pathname,
      data: { first_name: f.get('first_name').trim(), last_name: f.get('last_name').trim(), phone: f.get('phone').trim() },
    },
  });
  if (error) return authMsg(esc(error.message));
  if (!data.session) authMsg(`<b>¡Casi listo!</b><br>Te hemos enviado un correo a <b>${esc(f.get('email'))}</b>. Pulsa el enlace para confirmar tu cuenta y después entra.`);
};

$('#forgot').onclick = async () => {
  const email = $('#loginForm [name=email]').value;
  if (!email) return authMsg('Escribe tu correo arriba y vuelve a pulsar.');
  await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  authMsg('Si el correo existe, te hemos enviado un enlace para cambiar la contraseña.');
};

$('#logout').onclick = () => sb.auth.signOut();

// (no se llama a Supabase dentro del callback directamente: setTimeout evita bloqueos)
sb.auth.onAuthStateChange((event, session) => setTimeout(async () => {
  if (event === 'PASSWORD_RECOVERY') {
    const pw = await askNewPassword();
    if (pw) { const { error } = await sb.auth.updateUser({ password: pw }); toast(error ? error.message : 'Contraseña cambiada', !error); }
  }
  if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') return;
  if (session) start(); else showAuth();
}, 0));

function askNewPassword() {
  return new Promise(res => {
    authMsg(`<form id="pwForm" class="form"><label>Nueva contraseña<input type="password" minlength="6" required></label><button class="btn primary">Guardar</button></form>`);
    $('#auth').classList.remove('hidden');
    $('#pwForm').onsubmit = e => { e.preventDefault(); res(e.target.querySelector('input').value); };
  });
}

function showAuth() {
  me = null;
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  document.body.classList.remove('in-app');
}

// ---------------- App ----------------
async function start() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return showAuth();
  let { data, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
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
  $('#adminLink').classList.toggle('hidden', !me.is_admin);
  loadHome();
  const now = new Date(); calY = now.getFullYear(); calM = now.getMonth(); selDay = now.getDate();
}

let status = { sessions: 0 };
async function refreshMe() {
  const { data } = await sb.rpc('my_status');
  if (data) { status = data; renderSessions(); }
}

function renderSessions() {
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
  $('#enterBtn').disabled = n <= 0;
  $('#enterMsg').textContent = n <= 0 ? REASONS.sin_sesiones : '';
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
  $('#enterBtn').disabled = true;
  const { data, error } = await sb.rpc('generate_qr');
  if (error || !data?.ok) {
    $('#enterBtn').disabled = false;
    toast(REASONS[data?.reason] || 'No se pudo generar el QR', false);
    return refreshMe();
  }
  showQR(data.token, new Date(data.expires_at));
};

async function showQR(token, expires) {
  clearInterval(qrTimer);
  await QRCode.toCanvas($('#qrCanvas'), token, { width: 260, margin: 1, errorCorrectionLevel: 'M' });
  $('#qrBox').classList.remove('hidden');
  $('#enterBtn').classList.add('hidden');
  const total = 20000;
  const end = Date.now() + Math.min(total, Math.max(0, expires - Date.now() + 500)); // tolera relojes desajustados
  const tick = () => {
    const left = end - Date.now();
    if (left <= 0) return hideQR();
    $('#qrSecs').textContent = Math.ceil(left / 1000);
    $('#qrBar').style.width = (left / total * 100) + '%';
  };
  tick();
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
$('#prevM').onclick = () => { calM--; if (calM < 0) { calM = 11; calY--; } selDay = null; loadMonth(); };
$('#nextM').onclick = () => { calM++; if (calM > 11) { calM = 0; calY++; } selDay = null; loadMonth(); };

async function loadMonth() {
  $('#monthTitle').textContent = `${MONTHS[calM]} ${calY}`;
  const from = new Date(calY, calM, 1), to = new Date(calY, calM + 1, 1);
  const { data } = await sb.rpc('get_classes', { p_from: from.toISOString(), p_to: to.toISOString() });
  monthClasses = data || [];
  drawMonth();
}

function drawMonth() {
  renderMonth($('#calendar'), calY, calM, monthClasses, selDay, d => { selDay = d; drawMonth(); });
  drawDay();
}

function drawDay() {
  if (!selDay) { $('#dayTitle').textContent = 'Elige un día'; $('#dayClasses').innerHTML = ''; return; }
  const day = new Date(calY, calM, selDay);
  $('#dayTitle').textContent = day.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
  const list = monthClasses.filter(c => new Date(c.starts_at).getDate() === selDay);
  const now = Date.now();
  $('#dayClasses').innerHTML = list.length ? list.map(c => {
    const left = c.capacity - c.booked;
    const past = new Date(c.starts_at) < now;
    const btn = past ? '<span class="muted small">Finalizada</span>'
      : c.mine ? `<button class="btn small ghost" data-cancel="${c.id}">Cancelar</button>`
      : left > 0 ? `<button class="btn small primary" data-book="${c.id}">Apuntarme</button>`
      : '<span class="tag">Completa</span>';
    return `<div class="card class-item${c.mine ? ' mine' : ''}">
      <div><b>${esc(c.title)}</b> <span class="muted">${fmtTime(c.starts_at)} · ${c.duration_min} min</span>
      ${c.coach ? `<div class="small muted">Con ${esc(c.coach)}</div>` : ''}
      ${c.description ? `<div class="small">${nl2br(c.description)}</div>` : ''}
      ${left <= 0 && !c.mine ? '<div class="small"><span class="tag red">Completa</span></div>' : ''}</div>
      <div>${btn}</div></div>`;
  }).join('') : '<p class="muted">No hay clases este día.</p>';
  $('#dayClasses').querySelectorAll('[data-book]').forEach(b => b.onclick = async () => {
    const { data, error } = await sb.rpc('book_class', { p_class: +b.dataset.book });
    if (error || !data?.ok) toast(REASONS[data?.reason] || 'No se pudo reservar', false);
    else toast('¡Apuntado!');
    loadMonth();
  });
  $('#dayClasses').querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => {
    await sb.from('bookings').delete().eq('class_id', +b.dataset.cancel).eq('user_id', me.id);
    toast('Reserva cancelada');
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
window.addEventListener('appinstalled', () => { hideInstall(); toast('¡GymReto instalada!'); });
if (isIOS && !standalone) showInstall('Pulsa Instalar y te explicamos cómo en 3 pasos.');
$('#installBtn').onclick = async () => {
  if (installEvt) {
    installEvt.prompt();
    const { outcome } = await installEvt.userChoice;
    installEvt = null;
    if (outcome === 'accepted') hideInstall();
  } else if (isIOS) {
    $('#iosDlg').showModal();
  } else {
    toast('Abre el menú ⋮ del navegador y pulsa "Instalar app" o "Añadir a pantalla de inicio".');
  }
};
$('#iosClose').onclick = () => $('#iosDlg').close();
$('#installClose').onclick = () => { localStorage.setItem('install_closed', '1'); hideInstall(); };
