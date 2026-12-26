// Envía una notificación al móvil (Web Push) a todos los dispositivos de un cliente.
// Solo la llama la base de datos (función send_push), con la clave privada push_secret.
// Las claves de envío (VAPID) se crean solas la primera vez y se guardan en app_settings.
import webpush from 'npm:web-push@3.6.7';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${URL_}/rest/v1/${path}`, {
    ...init, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...init.headers },
  });
  if (!r.ok) throw new Error(`${path.split('?')[0]}: ${r.status} ${await r.text()}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  try {
    const rows = await db('app_settings?select=key,value&key=in.(push_secret,vapid_public,vapid_private,app_url)');
    const cfg = Object.fromEntries(rows.map((r: { key: string; value: string }) => [r.key, r.value]));
    if (!cfg.push_secret || req.headers.get('x-push-secret') !== cfg.push_secret) return json({ error: 'no_autorizado' }, 401);

    if (!cfg.vapid_public || !cfg.vapid_private) {
      const k = webpush.generateVAPIDKeys();
      await db('app_settings', { method: 'POST', body: JSON.stringify([
        { key: 'vapid_public', value: k.publicKey }, { key: 'vapid_private', value: k.privateKey }]) });
      cfg.vapid_public = k.publicKey; cfg.vapid_private = k.privateKey;
    }

    const { user_id, title, body, tag } = await req.json();
    if (!user_id) return json({ ok: true, ready: true });

    const subs = await db(`push_subs?select=endpoint,p256dh,auth&user_id=eq.${encodeURIComponent(user_id)}`);
    const results = await Promise.all(subs.map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
      try {
        const d = webpush.generateRequestDetails(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title, body, tag }),
          { TTL: 3 * 86400, urgency: 'high', contentEncoding: 'aes128gcm',
            vapidDetails: { subject: cfg.app_url || URL_, publicKey: cfg.vapid_public, privateKey: cfg.vapid_private } });
        const r = await fetch(d.endpoint, { method: d.method, headers: d.headers as HeadersInit, body: d.body, redirect: 'manual' });
        const text = await r.text();
        // 404 / 410: el cliente quitó el permiso, cerró sesión o desinstaló la app
        if (r.status === 404 || r.status === 410) {
          await db(`push_subs?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE' });
        }
        return r.ok ? { status: r.status } : { status: r.status, error: text.slice(0, 200) };
      } catch (e) { return { status: 0, error: String(e).slice(0, 200) }; }
    }));
    return json({ ok: true, results });
  } catch (e) {
    console.error(e);
    return json({ error: 'fallo_interno' }, 500);
  }
});
