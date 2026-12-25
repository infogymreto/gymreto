// PAR-Q: cuestionario de salud antes de entrenar. Lo rellena el cliente y solo lo ven él y el jefe
// (lo decide la base de datos, ver supabase/schema.sql).
import { sb, $, esc, nl2br, toast } from './common.js?v=33';

export const PARQ = {
  q1: '¿Te ha dicho alguna vez un médico que tienes un problema de corazón y que solo debes hacer la actividad física que te recomiende un médico?',
  q2: '¿Notas dolor en el pecho cuando haces actividad física?',
  q3: 'En el último mes, ¿has tenido dolor en el pecho sin estar haciendo actividad física?',
  q4: '¿Pierdes el equilibrio por mareos o has perdido alguna vez el conocimiento?',
  q5: '¿Tienes algún problema en los huesos o en las articulaciones (por ejemplo, espalda, rodilla o cadera) que pueda empeorar con la actividad física?',
  q6: '¿Te receta actualmente un médico medicación para la tensión arterial o para el corazón?',
  q7: '¿Conoces alguna otra razón por la que no deberías hacer actividad física?',
};
const longDate = d => new Date(d).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
// Vale 12 meses
const expires = p => { const d = new Date(p.created_at); d.setFullYear(d.getFullYear() + 1); return d; };
const isValid = p => !!p && expires(p) > new Date();
const latest = id => sb.from('parq').select('*').eq('user_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle();

// ---------- Cliente ----------
let me = null, last = null;
const closedKey = () => 'gr_parq_closed_' + me.id;

// Al entrar: si falta, se abre una vez. Si lo cierra con la X, queda solo la tira pequeña hasta que lo rellene.
export async function initParq(profile) {
  me = profile;
  $('#parqBar').classList.add('hidden');
  $('#parqMine').classList.add('hidden');
  if (me.is_admin) return;
  const { data, error } = await latest(me.id);
  if (error || me !== profile) return; // sin conexión no se molesta
  last = data;
  drawNotice();
  if (!isValid(last) && !localStorage.getItem(closedKey()) && !document.querySelector('dialog[open]')) openParq();
}

function drawNotice() {
  const ok = isValid(last);
  $('#parqBar').classList.toggle('hidden', ok);
  $('#parqBarText').textContent = last ? 'Renueva tu cuestionario de salud' : 'Falta tu cuestionario de salud';
  $('#parqMine').classList.toggle('hidden', !ok);
}

function openParq() {
  const f = $('#parqForm');
  if (!$('#parqQs').children.length) $('#parqQs').innerHTML = Object.entries(PARQ).map(([k, q], i) => `
    <fieldset class="parq-q"><legend>${i + 1}. ${q}</legend>
      <div class="seg small-seg"><label><input type="radio" name="${k}" value="1" required><span>Sí</span></label>
      <label><input type="radio" name="${k}" value="0" required><span>No</span></label></div></fieldset>`).join('');
  if (f.dataset.user !== me.id) { // se conserva lo que estaba a medias, pero nunca lo de otra persona
    f.reset(); f.dataset.user = me.id;
    f.signed.value = `${me.first_name} ${me.last_name}`.trim();
    if (last) {
      for (const k in PARQ) f[k].value = last.answers[k] ? '1' : '0';
      f.detail.value = last.detail; f.signed.value = last.signed_by; f.guardian.value = last.guardian;
    }
  }
  $('#parqLast').textContent = last ? `Lo rellenaste el ${longDate(last.created_at)}. Si algo ha cambiado, corrígelo y vuelve a guardarlo.` : '';
  $('#parqStep').classList.remove('hidden'); $('#parqDone').classList.add('hidden');
  drawYes();
  $('#parqDlg').showModal();
  $('#parqDlg').scrollTop = 0;
}
const anyYes = () => Object.keys(PARQ).some(k => $('#parqForm')[k].value === '1');
function drawYes() { $('#parqYes').classList.toggle('hidden', !anyYes()); }

export function bindParq() {
  $('#parqOpen').onclick = $('#parqMine').onclick = openParq;
  $('#parqClose').onclick = () => $('#parqDlg').close();
  $('#parqOk').onclick = () => $('#parqDlg').close();
  // También al cerrar con Esc o el botón atrás del móvil
  $('#parqDlg').addEventListener('close', () => { if (me && !isValid(last)) localStorage.setItem(closedKey(), '1'); });
  $('#parqForm').addEventListener('change', drawYes);
  $('#parqForm').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, b = f.querySelector('[type=submit]');
    b.disabled = true; b.textContent = 'Guardando…';
    const yes = anyYes();
    const answers = Object.fromEntries(Object.keys(PARQ).map(k => [k, f[k].value === '1']));
    try {
      const { data, error } = await sb.rpc('submit_parq', { p_answers: answers, p_detail: yes ? f.detail.value : '',
        p_signed_by: f.signed.value, p_guardian: f.guardian.value, p_consent: f.consent.checked });
      if (error || !data?.ok) return toast('No se pudo guardar. Inténtalo de nuevo.', false);
      last = { answers, detail: yes ? f.detail.value.trim() : '', signed_by: f.signed.value.trim(), guardian: f.guardian.value.trim(), created_at: new Date().toISOString() };
      localStorage.removeItem(closedKey());
      f.dataset.user = ''; // la próxima vez se rellena con lo guardado
      drawNotice();
      $('#parqDoneText').textContent = yes
        ? 'Has respondido «Sí» a alguna pregunta. Habla con tu médico antes de entrenar o de aumentar la intensidad, y cuéntaselo también a tu entrenador.'
        : 'Puedes empezar a entrenar poco a poco. Si estás enfermo o embarazada, o si tu salud cambia, consulta a tu médico y actualiza el cuestionario.';
      $('#parqStep').classList.add('hidden'); $('#parqDone').classList.remove('hidden');
      $('#parqDlg').scrollTop = 0;
    } catch { toast('No hay conexión. Inténtalo de nuevo.', false); }
    finally { b.disabled = false; b.textContent = 'Guardar'; }
  };
}

// Al cerrar sesión no se queda nada en pantalla para la siguiente persona
export function clearParq() {
  me = last = null;
  const f = $('#parqForm'); f.reset(); f.dataset.user = '';
  if ($('#parqDlg').open) $('#parqDlg').close();
}

// ---------- Ficha del cliente (jefe) ----------
export async function showParq(id, stillOpen) {
  $('#uParqTag').textContent = '…'; $('#uParqTag').className = 'tag'; $('#uParq').innerHTML = '';
  const { data: p, error } = await latest(id);
  if (!stillOpen()) return;
  const n = p ? Object.values(p.answers).filter(Boolean).length : 0;
  const [txt, cls] = error ? ['No se pudo cargar', ''] : !p ? ['Sin rellenar', ''] : !isValid(p) ? ['Caducado', 'amber']
    : n ? [`${n} «Sí»`, 'red'] : ['Todo «No»', 'green'];
  $('#uParqTag').textContent = txt; $('#uParqTag').className = 'tag ' + cls;
  if (error) return;
  $('#uParq').innerHTML = !p ? '<p class="muted">El cliente todavía no lo ha rellenado. Le sale un aviso en su app.</p>' : `
    <p class="small muted">Firmado por ${esc(p.signed_by)}${p.guardian ? ` · madre, padre o tutor: ${esc(p.guardian)}` : ''} el ${longDate(p.created_at)}. ${isValid(p) ? 'Vale' : 'Valía'} hasta el ${longDate(expires(p))}.</p>
    ${n ? '<p class="alert-item amber">Ha respondido «Sí». Conviene que consulte a su médico antes de entrenar.</p>' : ''}
    ${p.detail ? `<p><b>Lo que ha explicado:</b><br>${nl2br(p.detail)}</p>` : ''}
    <div class="list">${Object.entries(PARQ).map(([k, q]) => `<div class="item"><span class="small">${q}</span><span class="tag ${p.answers[k] ? 'red' : ''}">${p.answers[k] ? 'Sí' : 'No'}</span></div>`).join('')}</div>`;
}
