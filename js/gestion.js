// Gestión: pagos, gastos y factura global de las ventas en efectivo. Solo la usa el jefe.
// Los permisos están en la base de datos (supabase/schema.sql); el código (PIN) es una segunda barrera en la pantalla.
import { sb, $, esc, toast } from './common.js?v=35';

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => ymd(new Date());
const fd = s => s ? s.slice(0, 10).split('-').reverse().join('/') : '—';
const num = n => (Number(n) || 0).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
const euro = n => num(n) + ' €';
const sum = (rows, k = 'amount') => rows.reduce((a, r) => a + Math.round(Number(r[k]) * 100), 0) / 100;
const nPays = l => `${l.length} pago${l.length === 1 ? '' : 's'}`;
const METHODS = ['efectivo', 'tarjeta', 'bizum', 'transferencia'];
const ERRORS = {
  pago_facturado: 'Ese pago ya está en una factura global. Si es la última, bórrala antes',
  faltan_datos_fiscales: 'Rellena y guarda antes tus datos fiscales: nombre, NIF, dirección, código postal y ciudad',
  fecha_anterior: 'La fecha no puede ser anterior a la de tu última factura',
  periodo_no_valido: 'Revisa las fechas del periodo',
  sin_ventas: 'No hay ventas en efectivo sin facturar en ese periodo',
  no_es_la_ultima: 'Solo se puede borrar la última factura, para no dejar huecos en la numeración',
};
export const errText = e => ERRORS[Object.keys(ERRORS).find(k => e.message.includes(k))] || e.message;

let askPin = async () => false;
export function initGestion(pin) { askPin = pin; }

// Lee todas las filas aunque sean más de 1000 (el máximo por petición)
async function fetchAll(query) {
  const rows = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await query().range(i, i + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
const fetchPayments = (from, to) => fetchAll(() => sb.from('payments').select('*, profiles(first_name,last_name,phone)')
  .gte('paid_on', from).lt('paid_on', to).order('paid_on', { ascending: false }).order('id', { ascending: false }));
const fetchExpenses = (from, to) => fetchAll(() => sb.from('expenses').select('*')
  .gte('spent_on', from).lt('spent_on', to).order('spent_on', { ascending: false }).order('id', { ascending: false }));

// Si el cliente ya no existe, se usan el nombre y el teléfono guardados en el pago
const payName = p => p.profiles ? `${p.profiles.first_name} ${p.profiles.last_name}` : p.client_name;
const payPhone = p => p.profiles ? p.profiles.phone : p.client_phone;

const month = () => $('#gMonth').value || ($('#gMonth').value = todayStr().slice(0, 7));
const monthRange = ym => { const [y, m] = ym.split('-').map(Number); return [`${ym}-01`, m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`]; };
const yearRange = y => [`${y}-01-01`, `${+y + 1}-01-01`];

// ---------- Pestaña ----------
let view = 'pays', payRows = [], expRows = [];
export async function loadGestion() {
  document.querySelectorAll('#gViews button').forEach(b => b.classList.toggle('active', b.dataset.g === view));
  for (const v of ['pays', 'exps', 'inv']) $('#g-' + v).classList.toggle('hidden', v !== view);
  $('#gMonthBox').classList.toggle('hidden', view === 'inv');
  if (view === 'inv') return loadInvoices();
  const range = monthRange(month());
  try { [payRows, expRows] = await Promise.all([fetchPayments(...range), fetchExpenses(...range)]); }
  catch (e) { return toast(e.message, false); }
  const inn = sum(payRows), out = sum(expRows);
  $('#gStats').innerHTML = `<div class="card stat green"><strong>${euro(inn)}</strong><span>Ingresos</span></div>
    <div class="card stat red"><strong>${euro(out)}</strong><span>Gastos</span></div>
    <div class="card stat ${inn < out ? 'red' : ''}"><strong>${euro(inn - out)}</strong><span>Resultado</span></div>`;
  drawPayments(); drawExpenses();
}
document.querySelectorAll('#gViews button').forEach(b => b.onclick = () => { view = b.dataset.g; loadGestion(); });
$('#gMonth').onchange = loadGestion;

// ---------- Pagos ----------
function filteredPays() {
  const q = $('#paySearch').value.toLowerCase().trim(), m = $('#payMethod').value;
  return payRows.filter(p => (!m || p.method === m) && (!q || `${payName(p)} ${payPhone(p)}`.toLowerCase().includes(q)));
}
// Método editable, para corregir un pago apuntado mal (si ya está facturado, no)
const methodSelect = p => p.invoice_id ? `${esc(p.method)} <span class="tag">facturado</span>`
  : `<select class="mini-select" data-method="${p.id}" aria-label="Método de pago">${[...new Set([p.method, ...METHODS])].map(m => `<option${m === p.method ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select>`;
function bindMethods(root, done) {
  root.querySelectorAll('[data-method]').forEach(s => s.onchange = async () => {
    s.disabled = true;
    const { error } = await sb.from('payments').update({ method: s.value }).eq('id', +s.dataset.method);
    toast(error ? errText(error) : '✓ Método cambiado', !error);
    done();
  });
}
function drawPayments() {
  const list = filteredPays(), by = {};
  list.forEach(p => (by[p.method] ||= []).push(p));
  $('#payStats').innerHTML = `<div class="card stat"><strong>${list.length}</strong><span>Pagos</span><em>${euro(sum(list))}</em></div>` +
    Object.entries(by).map(([k, v]) => `<div class="card stat"><strong>${euro(sum(v))}</strong><span>${esc(k)}</span></div>`).join('');
  const body = $('#payTable tbody');
  body.innerHTML = list.map(p => `<tr>
    <td>${fd(p.paid_on)}</td><td><b>${esc(payName(p))}</b>${p.profiles ? '' : ' <span class="tag">borrado</span>'}</td>
    <td class="small">${esc(p.concept || '—')}</td><td>${p.sessions || '—'}</td><td class="small">${methodSelect(p)}</td>
    <td class="nowrap"><b>${euro(p.amount)}</b></td><td class="small">${fd(p.period_to)}</td></tr>`).join('')
    || '<tr><td colspan="7" class="muted">No hay pagos este mes.</td></tr>';
  bindMethods(body, loadGestion);
}
$('#payMethod').onchange = drawPayments;
$('#paySearch').oninput = drawPayments;

// ---------- Gastos ----------
function drawExpenses() {
  $('#expTable tbody').innerHTML = expRows.map(x => `<tr>
    <td>${fd(x.spent_on)}</td><td><b>${esc(x.concept)}</b></td><td class="small">${esc(x.category)}</td>
    <td class="small">${esc(x.supplier || '—')}</td><td class="small">${esc(x.method)}</td><td class="nowrap"><b>${euro(x.amount)}</b></td>
    <td><button class="btn small danger" data-delexp="${x.id}" type="button">Borrar</button></td></tr>`).join('')
    || '<tr><td colspan="7" class="muted">No hay gastos este mes.</td></tr>';
  $('#expTable tbody').querySelectorAll('[data-delexp]').forEach(b => b.onclick = async () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = '¿Seguro?'; return; }
    b.disabled = true;
    const { error } = await sb.from('expenses').delete().eq('id', +b.dataset.delexp);
    toast(error ? error.message : '✓ Gasto borrado', !error);
    loadGestion();
  });
}
$('#expForm').spent_on.value = todayStr();
$('#expForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button'), day = f.spent_on.value;
  b.disabled = true;
  const { error } = await sb.from('expenses').insert({ spent_on: day, concept: f.concept.value.trim(), category: f.category.value,
    supplier: f.supplier.value.trim(), method: f.method.value, amount: +f.amount.value });
  b.disabled = false;
  if (error) return toast(error.message, false);
  f.reset(); f.spent_on.value = day;
  $('#gMonth').value = day.slice(0, 7); // para que se vea el gasto recién añadido
  toast('✓ Gasto añadido');
  loadGestion();
};

// ---------- Descargas (Excel y PDF) ----------
const KINDS = {
  pagos: {
    title: 'Pagos', fetch: fetchPayments, date: 'paid_on', totalAt: 6, right: [4, 6],
    head: ['Fecha', 'Cliente', 'Teléfono', 'Concepto', 'Sesiones', 'Método', 'Importe', 'Pagado hasta'],
    row: (p, n = num) => [fd(p.paid_on), payName(p) + (p.profiles ? '' : ' (borrado)'), payPhone(p), p.concept, p.sessions, p.method, n(p.amount), p.period_to ? fd(p.period_to) : ''],
  },
  gastos: {
    title: 'Gastos', fetch: fetchExpenses, date: 'spent_on', totalAt: 5, right: [5],
    head: ['Fecha', 'Concepto', 'Categoría', 'Proveedor / nº factura', 'Método', 'Importe'],
    row: (x, n = num) => [fd(x.spent_on), x.concept, x.category, x.supplier, x.method, n(x.amount)],
  },
};
const totalRow = (k, rows, n = num) => k.head.map((_, i) => i === k.totalAt ? n(sum(rows)) : i === k.totalAt - 1 ? 'Total' : '');
const plain = n => Number(n).toFixed(2).replace('.', ','); // sin puntos de miles, para que Excel lo lea como número
function saveCsv(k, rows, name) {
  // Un texto que empieza por = + - @ Excel lo tomaría como fórmula: se le pone delante un apóstrofo
  const cell = v => { v = String(v ?? ''); if (/^[=@\t\r]|^[+-](?![\d .,]+$)/.test(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; };
  const lines = [k.head, ...rows.map(r => k.row(r, plain)), totalRow(k, rows, plain)].map(r => r.map(cell).join(';'));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = name + '.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// La librería de PDF solo se carga cuando hace falta
let pdfLib;
const script = src => new Promise((ok, ko) => {
  const s = document.createElement('script');
  s.src = src; s.onload = ok; s.onerror = () => ko(new Error('No se pudo preparar el PDF. Revisa la conexión')); document.head.append(s);
});
async function newPdf(orientation) {
  pdfLib ||= script('vendor/jspdf.umd.min.js').then(() => script('vendor/jspdf.plugin.autotable.min.js')).catch(e => { pdfLib = null; throw e; });
  await pdfLib;
  return new window.jspdf.jsPDF({ orientation, unit: 'mm', format: 'a4' });
}
const TABLE = { theme: 'striped', margin: { left: 14, right: 14, bottom: 16 }, styles: { fontSize: 9, cellPadding: 1.8, overflow: 'linebreak' },
  headStyles: { fillColor: [10, 10, 10], textColor: [255, 196, 0] }, footStyles: { fillColor: [235, 235, 235], textColor: 20 }, showFoot: 'lastPage' };
const rightCols = cols => d => { if (cols.includes(d.column.index)) d.cell.styles.halign = 'right'; };
function pageNumbers(doc) {
  const n = doc.getNumberOfPages(), w = doc.internal.pageSize.getWidth(), h = doc.internal.pageSize.getHeight();
  doc.setFontSize(8).setTextColor(120).setFont('helvetica', 'normal');
  for (let i = 1; i <= n; i++) { doc.setPage(i); doc.text(`Página ${i} de ${n}`, w - 14, h - 8, { align: 'right' }); }
}
async function savePdf(k, rows, name, period) {
  const doc = await newPdf(k.head.length > 6 ? 'landscape' : 'portrait');
  doc.setFont('helvetica', 'bold').setFontSize(16).text(`GymReto · ${k.title}`, 14, 16);
  doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(90).text(period, 14, 22);
  doc.autoTable({ ...TABLE, startY: 27, head: [k.head], body: rows.map(r => k.row(r)), foot: [totalRow(k, rows)], didParseCell: rightCols(k.right) });
  pageNumbers(doc);
  doc.save(name + '.pdf');
}
document.querySelectorAll('[data-dl]').forEach(b => b.onclick = async () => {
  if (!(await askPin())) return;
  const [kind, span, fmt] = b.dataset.dl.split('-'), k = KINDS[kind], ym = month(), when = span === 'mes' ? ym : ym.slice(0, 4);
  b.disabled = true;
  try {
    // El mes sale con los filtros puestos; el año, completo
    const list = span === 'anio' ? await k.fetch(...yearRange(when)) : kind === 'pagos' ? filteredPays() : expRows;
    const rows = [...list].sort((x, y) => x[k.date].localeCompare(y[k.date]) || x.id - y.id);
    const extra = span === 'mes' && kind === 'pagos' ? [$('#payMethod').value, $('#paySearch').value.trim()].filter(Boolean).join(', ') : '';
    if (fmt === 'pdf') await savePdf(k, rows, `${kind}-${when}`, (span === 'mes' ? `Mes ${when.split('-').reverse().join('/')}` : `Año ${when}`) + (extra ? ` · Filtro: ${extra}` : ''));
    else saveCsv(k, rows, `${kind}-${when}`);
  } catch (e) { toast(e.message, false); }
  b.disabled = false;
});

// ---------- Factura global ----------
let fiscal = null, invoices = [], cash = [];
const invLabel = i => `${i.series}-${i.year}-${String(i.number).padStart(4, '0')}`;
const FISCAL = ['name', 'nif', 'address', 'zip', 'city', 'province', 'phone', 'email', 'customer', 'concept', 'note', 'series', 'vat_rate'];
const split = (total, rate) => { const base = Math.round(total / (1 + rate / 100) * 100) / 100; return [base, Math.round((total - base) * 100) / 100]; };

async function loadInvoices() {
  const [{ data: f, error }, { data: list, error: e2 }] = await Promise.all([
    sb.from('fiscal_settings').select('*').single(),
    sb.from('global_invoices').select('*').order('id', { ascending: false }),
  ]);
  if (error || e2) return toast((error || e2).message, false);
  const form = $('#fiscalForm'), first = !fiscal;
  fiscal = f; invoices = list;
  if (first) { // al volver a la pestaña no se pisa lo que esté a medio escribir
    for (const k of FISCAL) form[k].value = f[k];
    $('#fiscalBox').open = !f.nif;
    setPeriod('prev'); $('#invForm').issued.value = todayStr();
  }
  drawInvoices();
  loadCash();
}
$('#fiscalForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button'), row = {};
  for (const k of FISCAL) row[k] = f[k].value.trim();
  row.series = row.series.toUpperCase(); row.vat_rate = +row.vat_rate;
  b.disabled = true;
  const { data, error } = await sb.from('fiscal_settings').update(row).eq('id', true).select().single();
  b.disabled = false;
  if (error) return toast(error.message, false);
  fiscal = data; f.series.value = data.series;
  $('#fiscalBox').open = false;
  toast('✓ Datos fiscales guardados');
  drawCash();
};

function setPeriod(p) {
  const f = $('#invForm'), n = new Date(), y = n.getFullYear(), m = n.getMonth(), q = m - m % 3;
  const [a, b] = { prev: [new Date(y, m - 1, 1), new Date(y, m, 0)], month: [new Date(y, m, 1), new Date(y, m + 1, 0)],
    prevq: [new Date(y, q - 3, 1), new Date(y, q, 0)], quarter: [new Date(y, q, 1), new Date(y, q + 3, 0)] }[p];
  f.from.value = ymd(a); f.to.value = ymd(b);
}
document.querySelectorAll('[data-period]').forEach(b => b.onclick = () => { setPeriod(b.dataset.period); loadCash(); });
$('#invForm').from.onchange = $('#invForm').to.onchange = loadCash;

async function loadCash() {
  const f = $('#invForm'), from = f.from.value, to = f.to.value;
  cash = [];
  if (from && to && from <= to) {
    try {
      const next = new Date(to + 'T12:00'); next.setDate(next.getDate() + 1);
      const rows = await fetchPayments(from, ymd(next));
      if (from !== f.from.value || to !== f.to.value) return; // ya se ha elegido otro periodo
      cash = rows;
    } catch (e) { return toast(e.message, false); }
  }
  drawCash();
}
const billable = p => p.method === 'efectivo' && !p.invoice_id && Number(p.amount) > 0;
function drawCash() {
  const mine = cash.filter(billable), unknown = cash.filter(p => !p.invoice_id && !METHODS.includes(p.method));
  const done = cash.filter(p => p.invoice_id), other = cash.filter(p => METHODS.includes(p.method) && p.method !== 'efectivo');
  const total = sum(mine), rate = Number(fiscal.vat_rate), [base, vat] = split(total, rate);
  $('#invTotals').innerHTML = `<div class="card stat"><strong>${euro(total)}</strong><span>Ventas en efectivo</span><em>${nPays(mine)}, IVA incluido</em></div>
    <div class="card stat"><strong>${euro(base)}</strong><span>Base imponible</span></div>
    <div class="card stat"><strong>${euro(vat)}</strong><span>IVA ${String(rate).replace('.', ',')} %</span></div>`;
  $('#invNotes').innerHTML = [
    unknown.length && `<p class="alert-item amber">⚠️ Sin método: ${nPays(unknown)}. Márcalo en la lista de abajo: solo entra en la factura lo que pongas en efectivo.</p>`,
    done.length && `<p class="muted small">Ya en otra factura, no se repite: ${nPays(done)} (${euro(sum(done))}).</p>`,
    other.length && `<p class="muted small">Fuera de la factura: ${nPays(other)} con tarjeta, bizum o transferencia (${euro(sum(other))}).</p>`,
  ].filter(Boolean).join('');
  const rows = [...unknown, ...mine], body = $('#cashTable tbody');
  $('#cashCount').textContent = rows.length;
  if (unknown.length) $('#cashBox').open = true;
  body.innerHTML = rows.map(p => `<tr><td>${fd(p.paid_on)}</td><td><b>${esc(payName(p))}</b></td>
    <td class="small">${methodSelect(p)}</td><td class="nowrap"><b>${euro(p.amount)}</b></td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">No hay ventas en efectivo sin facturar en este periodo.</td></tr>';
  bindMethods(body, loadCash);
  $('#invBtn').disabled = !mine.length;
}
$('#invForm').onsubmit = async e => {
  e.preventDefault();
  if (!(await askPin())) return;
  const f = e.target, b = $('#invBtn');
  b.disabled = true;
  const { data, error } = await sb.rpc('create_global_invoice', { p_from: f.from.value, p_to: f.to.value, p_issued_on: f.issued.value });
  if (error) {
    b.disabled = false;
    if (error.message.includes('faltan_datos')) $('#fiscalBox').open = true;
    return toast(errText(error), false);
  }
  toast(`✓ Factura ${invLabel(data)} generada`);
  loadInvoices();
  invoicePdf(data).catch(err => toast(err.message, false));
};

function drawInvoices() {
  const last = {}; // solo se puede borrar la última de cada serie y año
  invoices.forEach(i => { const k = i.series + i.year; last[k] = Math.max(last[k] || 0, i.number); });
  $('#invList').innerHTML = invoices.map(i => `<div class="item"><div><b>${esc(invLabel(i))}</b> · ${euro(i.total)}
      <div class="small muted">${fd(i.issued_on)} · ventas del ${fd(i.period_from)} al ${fd(i.period_to)} · base ${euro(i.base)} + IVA ${euro(i.vat)}</div></div>
    <div class="row-btns"><button class="btn small ghost" data-pdf="${i.id}" type="button">⬇️ PDF</button>
      ${last[i.series + i.year] === i.number ? `<button class="btn small danger" data-delinv="${i.id}" type="button">Borrar</button>` : ''}</div></div>`).join('')
    || '<p class="muted">Todavía no hay facturas.</p>';
  $('#invList').querySelectorAll('[data-pdf]').forEach(b => b.onclick = async () => {
    if (!(await askPin())) return;
    invoicePdf(invoices.find(i => i.id === +b.dataset.pdf)).catch(err => toast(err.message, false));
  });
  $('#invList').querySelectorAll('[data-delinv]').forEach(b => b.onclick = async () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = '¿Seguro?'; return; }
    b.disabled = true;
    const { error } = await sb.rpc('delete_last_global_invoice', { p_id: +b.dataset.delinv });
    toast(error ? errText(error) : '✓ Factura borrada. Sus pagos se pueden facturar otra vez', !error);
    loadInvoices();
  });
}

async function invoicePdf(i) {
  const doc = await newPdf('portrait'), f = i.fiscal, R = 196;
  const rate = String(Number(i.vat_rate)).replace('.', ',');
  doc.setFont('helvetica', 'bold').setFontSize(18).text('FACTURA GLOBAL', R, 20, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(10);
  doc.text([`Nº ${invLabel(i)}`, `Fecha: ${fd(i.issued_on)}`, `Ventas del ${fd(i.period_from)} al ${fd(i.period_to)}`], R, 27, { align: 'right' });
  const who = [`NIF: ${f.nif}`, f.address, [f.zip, f.city, f.province && f.province !== f.city ? `(${f.province})` : ''].filter(Boolean).join(' '),
    [f.phone, f.email].filter(Boolean).join(' · ')].filter(Boolean);
  const name = doc.setFont('helvetica', 'bold').setFontSize(12).splitTextToSize(f.name, 95);
  doc.text(name, 14, 20);
  let y = 20 + name.length * 5.2;
  const lines = doc.setFont('helvetica', 'normal').setFontSize(10).splitTextToSize(who.join('\n'), 95);
  doc.text(lines, 14, y);
  y = Math.max(y + lines.length * 4.4, 42) + 4;
  const about = doc.splitTextToSize([`Cliente: ${f.customer}`, `Concepto: ${f.concept}`].join('\n'), 182);
  doc.setDrawColor(200).line(14, y - 2, R, y - 2);
  doc.text(about, 14, y + 4);
  y += about.length * 4.4 + 5;
  doc.autoTable({ ...TABLE, startY: y, head: [['Día', 'Cobros en efectivo', 'Importe (IVA incluido)']],
    body: i.days.map(d => [fd(d.d), d.n, euro(d.total)]), foot: [['Total', i.n_payments, euro(i.total)]], didParseCell: rightCols([1, 2]) });
  doc.autoTable({ startY: doc.lastAutoTable.finalY + 6, margin: { left: 116, right: 14, bottom: 16 }, theme: 'plain', pageBreak: 'avoid',
    styles: { fontSize: 10, cellPadding: 1.6 }, didParseCell: d => {
      if (d.column.index === 1) d.cell.styles.halign = 'right';
      if (d.row.index === 2) Object.assign(d.cell.styles, { fontStyle: 'bold', fontSize: 12, fillColor: [255, 196, 0], textColor: 10 });
    }, body: [['Base imponible', euro(i.base)], [`IVA ${rate} %`, euro(i.vat)], ['TOTAL', euro(i.total)]] });
  if (f.note) doc.autoTable({ startY: doc.lastAutoTable.finalY + 6, margin: { left: 14, right: 14, bottom: 16 }, theme: 'plain',
    styles: { fontSize: 9, textColor: 90, cellPadding: 0 }, body: [[f.note]] });
  pageNumbers(doc);
  doc.save(`factura-global-${invLabel(i)}.pdf`);
}
