// Notificaciones en el móvil (llegan aunque la app esté cerrada)
import { sb, $, toast } from './common.js?v=40';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const toBytes = b64 => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const same = (buf, bytes) => { const a = new Uint8Array(buf || 0); return a.length === bytes.length && a.every((x, i) => x === bytes[i]); };

// Apunta este móvil a los avisos del cliente que ha entrado
async function subscribe(hello) {
  const { data: key, error } = await sb.rpc('push_key');
  if (error || !key) throw error || new Error('sin_clave');
  const bytes = toBytes(key);
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !same(sub.options.applicationServerKey, bytes)) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  const { keys } = sub.toJSON();
  const { error: e2 } = await sb.rpc('save_push', { p_endpoint: sub.endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth, p_hello: hello });
  if (e2) throw e2;
}

function bar(text, button) {
  $('#pushBar').classList.toggle('hidden', !text);
  if (text) { $('#pushText').textContent = text; $('#pushBtn').textContent = button; }
}

export function initPush(isBoss) {
  if (!supported) {
    // En iPhone solo hay notificaciones con la app instalada en la pantalla de inicio
    if (isIOS && !standalone) {
      bar('Instala la app para recibir avisos', 'Instalar');
      $('#pushBtn').onclick = () => $('#iosDlg').showModal();
    }
    return;
  }
  if (Notification.permission === 'granted') { bar(''); subscribe(false).catch(() => {}); return; }
  if (Notification.permission === 'denied') return bar('');
  bar(isBoss ? 'Recibe los avisos en este móvil' : 'Recibe un aviso cuando venza tu cuota', 'Activar');
  $('#pushBtn').onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const p = await Notification.requestPermission();
      if (p === 'granted') { await subscribe(true); bar(''); toast('¡Avisos activados!'); }
      else if (p === 'denied') { bar(''); toast('Has bloqueado los avisos. Puedes permitirlos en los ajustes del móvil.', false); }
    } catch { toast('No se pudieron activar los avisos. Inténtalo de nuevo.', false); }
    b.disabled = false;
  };
}

// Al salir, este móvil deja de recibir los avisos de esa persona
export async function stopPush() {
  if (!supported) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    await sub?.unsubscribe();
  } catch {}
}
