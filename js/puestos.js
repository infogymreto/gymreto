// Puestos (personal con login propio) y Vigilancia: solo los usa el jefe.
// Los permisos y el registro están en la base de datos (supabase/schema.sql); aquí solo se muestran.
import { sb, $, esc, fmtDateTime, toast } from './common.js?v=38';

export const STAFF_DOMAIN = '@puesto.invalid';
// "Marín López" -> "marin.lopez": el usuario con el que entra el puesto
export const loginOf = name => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');

const ERRORS = {
  contrasena_corta: 'La contraseña tiene que tener entre 8 y 72 caracteres',
  nombre_no_valido: 'Escribe un nombre válido',
  no_existe: 'Ese puesto ya no existe',
};
const errText = e => ERRORS[Object.keys(ERRORS).find(k => e.message.includes(k))] || e.message;
const when = d => d ? fmtDateTime(d) : 'nunca';

let staff = [];
async function fetchStaff() {
  const { data, error } = await sb.rpc('staff_list');
  if (error) toast(error.message, false); else staff = data || [];
  return !error;
}

// ---------- Puestos ----------
export async function loadStaff() {
  if (!await fetchStaff()) return;
  $('#staffList').innerHTML = staff.filter(s => !s.deleted).map(s => `<div class="card staff" data-id="${s.id}">
    <div class="class-item">
      <div><b>${esc(s.name)}</b> <span class="tag ${s.active ? 'green' : 'red'}">${s.active ? 'Con acceso' : 'Bloqueado'}</span>
        <div class="small muted">Entra con: ${esc(s.login)}</div>
        <div class="small muted">Último inicio de sesión: ${when(s.last_login)}</div></div>
    </div>
    <div class="row-btns wrap">
      <button class="btn small ghost" data-act="watch">👁 Ver actividad</button>
      ${s.login.includes('@') ? '' : '<button class="btn small ghost" data-act="pass">Cambiar contraseña</button>'}
      <button class="btn small ghost" data-act="block">${s.active ? 'Bloquear' : 'Desbloquear'}</button>
      <button class="btn small danger" data-act="del">Quitar puesto</button>
    </div>
    <form class="inline hidden"><input name="pass" minlength="8" maxlength="72" required autocomplete="off" placeholder="Contraseña nueva (mínimo 8)">
      <button class="btn small primary">Guardar</button></form>
  </div>`).join('') || '<p class="muted">Todavía no hay puestos.</p>';

  $('#staffList').querySelectorAll('.staff').forEach(card => {
    const s = staff.find(x => x.id === card.dataset.id), form = card.querySelector('form');
    const run = async (btn, fn, args, ok) => {
      btn.disabled = true;
      const { error } = await sb.rpc(fn, args);
      btn.disabled = false;
      if (error) return toast(errText(error), false);
      toast(ok); loadStaff();
    };
    card.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
      if (b.dataset.act === 'watch') return openWatch(s.id);
      if (b.dataset.act === 'pass') { form.classList.toggle('hidden'); return form.pass.focus(); }
      if (b.dataset.act === 'block') return run(b, 'staff_set_active', { p_id: s.id, p_active: !s.active }, s.active ? `${s.name} ya no puede entrar` : `${s.name} puede entrar otra vez`);
      if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = '¿Seguro?'; return; }
      run(b, 'staff_delete', { p_id: s.id }, 'Puesto quitado');
    });
    form.onsubmit = e => {
      e.preventDefault();
      run(form.querySelector('button'), 'staff_set_password', { p_id: s.id, p_pass: form.pass.value }, 'Contraseña cambiada');
    };
  });
}

// En la ficha del cliente: ofrecer, renombrar o quitar el puesto
export async function drawOffer(client) {
  const f = $('#offerForm'), name = `${client.first_name} ${client.last_name}`.trim();
  f.classList.add('hidden');
  if (client.is_admin || !client.email) return; // sin correo no podría entrar al panel
  const { data: s, error } = await sb.from('staff').select('*').eq('id', client.id).is('deleted_at', null).maybeSingle();
  if (error) return toast(error.message, false);
  if ($('#userDlg').dataset.client !== client.id) return; // mientras cargaba se ha abierto otra ficha
  f.classList.remove('hidden');
  f.name.value = s?.name || name;
  $('#offerInfo').textContent = s ? `Tiene puesto${s.active ? '' : ' (bloqueado)'}. Entra al panel con su correo y su contraseña.`
    : 'Si le das un puesto, al entrar con su correo y su contraseña irá directo al panel.';
  $('#offerYes').textContent = !s ? 'Ofrecer puesto' : s.active ? 'Guardar nombre' : 'Desbloquear';
  const no = $('#offerNo'); no.classList.toggle('hidden', !s); no.dataset.confirm = ''; no.textContent = 'Quitar puesto';
  const run = async (btn, fn, args, ok) => {
    btn.disabled = true;
    const { error } = await sb.rpc(fn, args);
    btn.disabled = false;
    if (error) return toast(errText(error), false);
    toast(ok); drawOffer(client);
  };
  f.onsubmit = e => { e.preventDefault(); run($('#offerYes'), 'staff_offer', { p_user: client.id, p_name: f.name.value }, s ? 'Puesto guardado' : 'Puesto dado'); };
  no.onclick = () => {
    if (no.dataset.confirm !== '1') { no.dataset.confirm = '1'; no.textContent = '¿Seguro?'; return; }
    run(no, 'staff_delete', { p_id: client.id }, 'Puesto quitado. Sigue siendo cliente');
  };
}

// ---------- Vigilancia ----------
const PAGE = 100;
let limit = PAGE;
function openWatch(id) {
  $('#watchWho').dataset.want = id;
  document.querySelector('[data-tab=watch]').click();
}

export async function loadWatch() {
  if (!await fetchStaff()) return;
  const who = $('#watchWho'), keep = who.dataset.want || who.value;
  delete who.dataset.want;
  who.innerHTML = '<option value="">Todos</option><option value="jefe">Jefe</option>' +
    staff.map(s => `<option value="${s.id}">${esc(s.name)}${s.deleted ? ' (eliminado)' : ''}</option>`).join('') +
    '<option value="cliente">Clientes (altas y bajas)</option>';
  who.value = keep;
  $('#watchCards').innerHTML = staff.filter(s => !s.deleted).map(s => `<button class="card stat" data-id="${s.id}">
    <strong>${s.ops_today}</strong><span>${esc(s.name)}${s.active ? '' : ' 🔒'}</span>
    <em>operaciones hoy</em><em>Entró: ${when(s.last_login)}</em></button>`).join('');
  $('#watchCards').querySelectorAll('[data-id]').forEach(b => b.onclick = () => { who.value = b.dataset.id; limit = PAGE; drawWatch(); });
  drawWatch();
}

async function drawWatch() {
  const who = $('#watchWho').value, kind = $('#watchKind').value, day = $('#watchDay').value;
  let q = sb.from('audit_log').select('*').order('at', { ascending: false }).order('id', { ascending: false }).limit(limit + 1);
  if (who === 'jefe' || who === 'cliente') q = q.eq('actor_role', who); else if (who) q = q.eq('actor', who);
  if (kind) q = q.eq('kind', kind);
  if (day) {
    const d0 = new Date(day + 'T00:00'), d1 = new Date(d0); d1.setDate(d1.getDate() + 1);
    q = q.gte('at', d0.toISOString()).lt('at', d1.toISOString());
  }
  const { data, error } = await q;
  if (error) return toast(error.message, false);
  $('#watchMore').classList.toggle('hidden', data.length <= limit);

  // Cambiar una serie de clases son muchas operaciones iguales seguidas: se enseñan en una línea
  const rows = [];
  for (const r of data.slice(0, limit)) {
    const last = rows[rows.length - 1];
    if (last && r.action === 'Cambió una clase' && last.action === r.action && last.actor === r.actor && new Date(last.at) - new Date(r.at) < 60000) { last.more++; continue; }
    rows.push({ ...r, more: 0 });
  }
  $('#watchTable tbody').innerHTML = rows.map(r => `<tr>
    <td class="small nowrap">${fmtDateTime(r.at)}</td>
    <td><b>${esc(r.actor_name)}</b>${r.actor_role === 'puesto' ? '' : ` <span class="tag">${esc(r.actor_role)}</span>`}</td>
    <td><span class="${/^(Borró|Quitó|Eliminó|Bloqueó)/.test(r.action) ? 'op-del' : ''}">${esc(r.action)}</span>
      <div class="small muted">${esc(r.detail)}${r.more ? ` <b>(y ${r.more} clase${r.more === 1 ? '' : 's'} más)</b>` : ''}</div></td>
    <td class="small">${esc(r.client_name) || '—'}</td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">No hay operaciones con estos filtros.</td></tr>';
}
['#watchWho', '#watchKind', '#watchDay'].forEach(s => $(s).onchange = () => { limit = PAGE; drawWatch(); });
$('#watchMore').onclick = () => { limit += PAGE; drawWatch(); };
setInterval(() => { if (!document.hidden && !$('#tab-watch').classList.contains('hidden')) drawWatch(); }, 30000);
