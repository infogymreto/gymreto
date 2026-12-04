# Correos de registro en español con el diseño de GymReto

## Paso 1: enviar los correos de Supabase por Resend

En Supabase, entra en **Authentication → Emails → SMTP Settings** y activa **Enable custom SMTP**. Rellena:

| Campo | Qué poner |
|---|---|
| Sender email | avisos@gymreto.com |
| Sender name | GymReto |
| Host | smtp.resend.com |
| Port | 465 |
| Username | resend |
| Password | tu clave de Resend (la que empieza por `re_`). No la mandes por el chat. |

Pulsa **Save**.

## Paso 2: poner las plantillas en español

Ve a **Authentication → Emails → Templates**. En cada plantilla, pon el asunto en **Subject**, borra todo lo que hay en **Body** (pestaña *Source*), pega el código y pulsa **Save**.

### Confirm sign up

Subject: **Confirma tu correo en GymReto**

Body:

```html
<div style="background:#f2f2f2;padding:24px 12px">
<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#0a0a0a;color:#f5f5f5;padding:28px 24px;border-radius:14px">
  <img src="https://infogymreto.github.io/gymreto/logo.png" alt="GymReto" width="64" height="64" style="display:block;margin:0 0 16px">
  <h2 style="color:#ffc400;margin:0 0 12px;font-size:24px">¡Bienvenido a GymReto!</h2>
  <p style="font-size:16px;line-height:1.5;margin:0 0 20px">Gracias por registrarte. Pulsa el botón para confirmar tu correo y empezar a usar la app.</p>
  <p style="margin:0 0 20px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#ffc400;color:#0a0a0a;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold;font-size:16px">Confirmar mi correo</a></p>
  <p style="color:#888;font-size:12px;line-height:1.5;margin:24px 0 0">Si no has sido tú, ignora este correo.<br>GymReto</p>
</div>
</div>
```

### Reset password

Subject: **Cambia tu contraseña de GymReto**

Body:

```html
<div style="background:#f2f2f2;padding:24px 12px">
<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#0a0a0a;color:#f5f5f5;padding:28px 24px;border-radius:14px">
  <img src="https://infogymreto.github.io/gymreto/logo.png" alt="GymReto" width="64" height="64" style="display:block;margin:0 0 16px">
  <h2 style="color:#ffc400;margin:0 0 12px;font-size:24px">Cambia tu contraseña</h2>
  <p style="font-size:16px;line-height:1.5;margin:0 0 20px">Hemos recibido una petición para cambiar la contraseña de tu cuenta de GymReto. Pulsa el botón para elegir una nueva.</p>
  <p style="margin:0 0 20px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#ffc400;color:#0a0a0a;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold;font-size:16px">Cambiar contraseña</a></p>
  <p style="color:#888;font-size:12px;line-height:1.5;margin:24px 0 0">Si no has sido tú, ignora este correo.<br>GymReto</p>
</div>
</div>
```

### Magic link

Subject: **Tu enlace para entrar en GymReto**

Body:

```html
<div style="background:#f2f2f2;padding:24px 12px">
<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#0a0a0a;color:#f5f5f5;padding:28px 24px;border-radius:14px">
  <img src="https://infogymreto.github.io/gymreto/logo.png" alt="GymReto" width="64" height="64" style="display:block;margin:0 0 16px">
  <h2 style="color:#ffc400;margin:0 0 12px;font-size:24px">Entra en GymReto</h2>
  <p style="font-size:16px;line-height:1.5;margin:0 0 20px">Pulsa el botón para entrar en tu cuenta de GymReto.</p>
  <p style="margin:0 0 20px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#ffc400;color:#0a0a0a;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold;font-size:16px">Entrar en GymReto</a></p>
  <p style="color:#888;font-size:12px;line-height:1.5;margin:24px 0 0">Si no has sido tú, ignora este correo.<br>GymReto</p>
</div>
</div>
```

### Change email address

Subject: **Confirma tu nuevo correo en GymReto**

Body:

```html
<div style="background:#f2f2f2;padding:24px 12px">
<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#0a0a0a;color:#f5f5f5;padding:28px 24px;border-radius:14px">
  <img src="https://infogymreto.github.io/gymreto/logo.png" alt="GymReto" width="64" height="64" style="display:block;margin:0 0 16px">
  <h2 style="color:#ffc400;margin:0 0 12px;font-size:24px">Confirma tu nuevo correo</h2>
  <p style="font-size:16px;line-height:1.5;margin:0 0 20px">Pulsa el botón para confirmar que quieres usar {{ .NewEmail }} en tu cuenta de GymReto.</p>
  <p style="margin:0 0 20px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#ffc400;color:#0a0a0a;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold;font-size:16px">Confirmar nuevo correo</a></p>
  <p style="color:#888;font-size:12px;line-height:1.5;margin:24px 0 0">Si no has sido tú, ignora este correo.<br>GymReto</p>
</div>
</div>
```

### Invite user

Subject: **Te han invitado a GymReto**

Body:

```html
<div style="background:#f2f2f2;padding:24px 12px">
<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#0a0a0a;color:#f5f5f5;padding:28px 24px;border-radius:14px">
  <img src="https://infogymreto.github.io/gymreto/logo.png" alt="GymReto" width="64" height="64" style="display:block;margin:0 0 16px">
  <h2 style="color:#ffc400;margin:0 0 12px;font-size:24px">Te han invitado a GymReto</h2>
  <p style="font-size:16px;line-height:1.5;margin:0 0 20px">Pulsa el botón para activar tu cuenta de GymReto.</p>
  <p style="margin:0 0 20px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#ffc400;color:#0a0a0a;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold;font-size:16px">Activar mi cuenta</a></p>
  <p style="color:#888;font-size:12px;line-height:1.5;margin:24px 0 0">Si no has sido tú, ignora este correo.<br>GymReto</p>
</div>
</div>
```

## Paso 3: probar

Registra un usuario nuevo con otro correo. Te debería llegar "Confirma tu correo en GymReto", enviado por GymReto <avisos@gymreto.com>, con el diseño negro y amarillo.
