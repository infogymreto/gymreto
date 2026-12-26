# GymReto · App de acceso

Web app sencilla para el gimnasio: registro de clientes, entrada con QR de 20 segundos,
sesiones que se descuentan al pasar por la puerta, calendario de clases y panel del jefe.

## Qué hay dentro

| Página | Para quién | Qué hace |
|---|---|---|
| `index.html` | Clientes | Registro (nombre, apellido, teléfono, correo) con correo de confirmación. Menú Home / Clases / Nutrición / Entreno. Botón **ENTRAR** que genera un QR válido 20 s. |
| `admin.html` | El jefe | Usuarios con sus entradas y sesiones, añadir/quitar sesiones, crear clases (con repetición semanal), ver apuntados, enviar avisos con texto e imagen, editar Nutrición y Entreno, crear lectores de puerta y el QR para recepción. |
| `admin.html` (alta manual) | El jefe y los puestos | **Usuarios → Registrar cliente**: nombre, apellido, teléfono y correo (opcional). Con correo, al cliente le llega el enlace para elegir contraseña; sin correo no puede usar la app hasta que se le añada en su ficha. |
| `admin.html` (puestos) | El personal | La persona se registra como cliente y el jefe pulsa **Ofrecer puesto** en su ficha; al entrar con su correo va directa al panel. Ve clientes, registra pagos, añade sesiones, gestiona clases y envía avisos. Todo queda apuntado en **Vigilancia**, que solo ve el jefe. |
| `admin.html` (Gestión) | Solo el jefe, con código | Pagos y gastos con descarga en Excel y PDF, y **factura global** de las ventas en efectivo: numeración propia, IVA separado, y cada pago entra como mucho en una factura. |
| `puerta.html` | La tablet/móvil de la entrada | Lee el QR con la cámara, lo comprueba y, si vale, descuenta 1 sesión, registra la entrada y (opcional) abre la puerta. |
| `supabase/schema.sql` | Instalación | Toda la base de datos y sus reglas de seguridad. |

**Reglas importantes**
- Las sesiones van en **bonos** con fecha de inicio y de caducidad. Si no se usan antes de caducar, se pierden.
  El jefe las añade desde la ficha del cliente: al **registrar un pago** (valen hasta el día antes del próximo pago)
  o como **sesiones sueltas** (1 semana, 1, 2 o 3 meses, o hasta una fecha).
- Cada cliente tiene su cuota: actividad, grupo, turno, importe, fecha de inicio y próximo pago.
  La situación se calcula sola: **Al día**, **Vence pronto** (7 días o menos) o **Vencido**.
- La cuota avisa sola al cliente **5 días antes** de vencer, **el día que vence**, y **3 y 15 días después** si sigue sin pagar.
  Llega a la app, al correo y al móvil (aunque la app esté cerrada) si el cliente pulsa **Activar** en Home. En iPhone hace falta tener la app instalada.
- La sesión se descuenta **cuando el lector valida el QR**, no al generarlo. Un QR caducado o ya usado no sirve.
- Con 0 sesiones el botón ENTRAR no genera QR y el lector deniega el acceso.
- El cliente puede cancelar una reserva **hasta 2 horas antes** de la clase.
- La cuenta del jefe no tiene límites: entra siempre, no gasta sesiones y no recibe avisos de caducidad ni de cuota.
- Los clientes no pueden cambiarse sus propias sesiones: solo el jefe.
- Cada cliente rellena en la app el cuestionario de salud **PAR-Q** (vale 12 meses). Solo lo ven él y el jefe, en su ficha; los puestos no.
  Un «Sí» no bloquea la entrada: avisa de que consulte a su médico.

## Puesta en marcha (una sola vez)

### 1. Supabase (base de datos, cuentas y correos) — gratis
1. Crea una cuenta en https://supabase.com y pulsa **New project** (región: Europa).
2. Ve a **SQL Editor → New query**, pega todo el contenido de `supabase/schema.sql` y pulsa **Run**.
3. Ve a **Project Settings → API** y copia **Project URL** y la clave **anon public**.
   Pégalas en `js/config.js` (esta clave es pública, se puede ver sin problema).

### 2. Publicar la app (darle un link)
- **Netlify** (vale con repositorio privado): https://app.netlify.com → *Add new site → Import from GitHub* → elige `gymreto` → *Deploy*. No hace falta configurar nada más.
- O **GitHub Pages** (solo si el repositorio es público): *Settings → Pages → Branch: main / root*.

### 3. Ajustes de correo en Supabase
1. **Authentication → URL Configuration**: pon en *Site URL* el link de la app (ej. `https://gymreto.netlify.app`).
2. **Authentication → Email Templates → Confirm signup**: puedes traducir el correo, por ejemplo:
   *Asunto:* `Confirma tu cuenta de GymReto` · *Texto:* `¡Bienvenido a GymReto! Pulsa aquí para confirmar: {{ .ConfirmationURL }}`
3. El envío de correos gratuito de Supabase es muy limitado (unos pocos por hora). Para el uso real, en
   **Project Settings → Authentication → SMTP** conecta un servicio gratuito como Brevo o Resend.

### 4. Hacerte jefe
Regístrate en la app con tu correo, confírmalo y ejecuta en el **SQL Editor**:
```sql
update public.profiles set is_admin = true where email = 'TU_CORREO';
```
Al volver a entrar verás el botón **Panel jefe**.

### 5. La puerta
1. En **Panel jefe → Puerta → Crear lector**, y abre el enlace "Abrir lector" en la tablet o móvil de la entrada.
2. Esa pantalla escanea los QR y muestra verde (bienvenido + sesiones restantes) o rojo (motivo).
3. Para abrir la cerradura sola, en el ⚙ del lector rellena los datos de **Shelly Cloud** (servidor, ID del dispositivo y Cloud key)
   y pulsa "Probar apertura". En la app de Shelly pon **Auto OFF a 2-3 segundos** para que el relé dé un pulso. Opciones de hardware:
   - **Relé wifi tipo Shelly (≈15-20 €)** conectado al abrepuertas eléctrico, usando el enlace de Shelly Cloud (https).
   - **Lector QR de control de acceso comercial**: puede llamar a la función `validate_qr(p_token, p_door_key)`
     de Supabase (`POST https://TU-PROYECTO.supabase.co/rest/v1/rpc/validate_qr` con la clave anon) y abrir si `ok` es `true`.
   - Mientras tanto, recepción usa el lector y abre a mano.

### Notificaciones en el móvil
Las envía la función `supabase/functions/push` (Edge Function, sin verificación de JWT: comprueba su propia clave `push_secret`).
Después de ejecutar `schema.sql` y desplegarla, se llama una vez para que cree sus claves:
`select net.http_post(url := setting('push_url'), headers := jsonb_build_object('x-push-secret', setting('push_secret'), 'Content-Type', 'application/json'), body := '{}'::jsonb);`

### 6. QR para recepción
En **Panel jefe → Puerta** aparece el QR con el link de la app: imprímelo y ponlo en recepción.

## Funcionar aunque haya bloqueos (partidos de fútbol)
- La app (GitHub Pages) y sus librerías se sirven sin depender de Cloudflare.
- El QR se genera en el móvil del cliente (firmado, cambia cada 10 s): no necesita internet.
- El lector de la puerta guarda la lista de clientes con sesiones y, si no hay conexión, valida el QR él solo,
  descuenta la sesión y apunta la entrada; la envía a la base de datos cuando vuelve internet.
- Conexión de reserva: si la directa a Supabase falla, la app prueba las direcciones de `SUPABASE_FALLBACKS`
  (`js/config.js`), por ejemplo un sitio de Netlify (`netlify.toml`) o Vercel (`vercel.json`) de este mismo repositorio.
