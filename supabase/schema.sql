-- =====================================================================
-- GymReto: base de datos completa
-- Pegar entero en Supabase > SQL Editor > New query > Run
-- =====================================================================

-- ---------- Perfiles de usuario ----------
create table if not exists public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  first_name  text not null default '',
  last_name   text not null default '',
  phone       text not null default '',
  email       text not null default '',
  sessions    int  not null default 0 check (sessions >= 0), -- ya no se usa: ver session_packs
  is_admin    boolean not null default false,
  created_at  timestamptz not null default now()
);
alter table public.profiles enable row level security;

-- ¿El usuario actual es el jefe?
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from profiles where id = auth.uid()), false);
$$;

-- ---------- Puestos: personal con su propio login (lo crea el jefe en el panel) ----------
-- id = el de auth.users, sin clave foránea: al eliminar el puesto se conserva su nombre para Vigilancia.
create table if not exists public.staff (
  id          uuid primary key,
  name        text not null,
  login       text not null,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create unique index if not exists staff_login on public.staff (login) where deleted_at is null;
-- own_login: es un cliente al que el jefe ha ofrecido un puesto; entra con su propio correo y contraseña
alter table public.staff add column if not exists own_login boolean not null default false;
alter table public.staff enable row level security;
drop policy if exists "jefe ve puestos" on public.staff;
create policy "jefe ve puestos" on public.staff for select using (public.is_admin());

-- ¿El usuario actual es un puesto con acceso? Se mira en cada operación, y la sesión tiene que seguir abierta:
-- al bloquear, eliminar o cambiar la contraseña, deja de funcionar al momento.
create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from staff s where s.id = auth.uid() and s.active and s.deleted_at is null
    and exists (select 1 from auth.sessions x where x.user_id = s.id and x.id::text = auth.jwt()->>'session_id'));
$$;
-- Jefe o puesto
create or replace function public.can_manage()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or public.is_staff();
$$;

drop policy if exists "perfil propio o admin" on public.profiles;
create policy "perfil propio o admin" on public.profiles
  for select using (auth.uid() = id or public.is_admin());
drop policy if exists "admin edita perfiles" on public.profiles;
create policy "admin edita perfiles" on public.profiles
  for update using (public.is_admin());

-- Al registrarse se crea el perfil con 8 sesiones
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from staff where id = new.id) then return new; end if; -- los puestos no son clientes
  insert into profiles (id, first_name, last_name, phone, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'first_name', ''),
    coalesce(new.raw_user_meta_data->>'last_name', ''),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    case when new.email like '%@cliente.invalid' then '' else coalesce(new.email, '') end -- alta manual sin correo
  );
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Crea el perfil si falta (por ejemplo, si alguien se registró antes de instalar esta base de datos)
create or replace function public.ensure_profile()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or exists (select 1 from staff where id = auth.uid()) then return; end if;
  insert into profiles (id, first_name, last_name, phone, email)
  select u.id,
         coalesce(u.raw_user_meta_data->>'first_name', ''),
         coalesce(u.raw_user_meta_data->>'last_name', ''),
         coalesce(u.raw_user_meta_data->>'phone', ''),
         coalesce(u.email, '')
  from auth.users u where u.id = auth.uid()
  on conflict (id) do nothing;
end $$;
grant execute on function public.ensure_profile() to authenticated;

-- Perfiles para usuarios que ya existían
insert into public.profiles (id, first_name, last_name, phone, email)
select u.id,
       coalesce(u.raw_user_meta_data->>'first_name', ''),
       coalesce(u.raw_user_meta_data->>'last_name', ''),
       coalesce(u.raw_user_meta_data->>'phone', ''),
       coalesce(u.email, '')
from auth.users u
where not exists (select 1 from public.staff s where s.id = u.id)
on conflict (id) do nothing;

-- ---------- Códigos QR de entrada (20 segundos) ----------
create table if not exists public.qr_tokens (
  token       text primary key,
  user_id     uuid not null references public.profiles on delete cascade,
  expires_at  timestamptz not null,
  used_at     timestamptz
);
alter table public.qr_tokens enable row level security; -- sin políticas: solo vía funciones

-- ---------- Registro de entradas ----------
create table if not exists public.entries (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles on delete cascade,
  door        text not null default '',
  created_at  timestamptz not null default now()
);
alter table public.entries enable row level security;
drop policy if exists "entradas propias o admin" on public.entries;
create policy "entradas propias o admin" on public.entries
  for select using (auth.uid() = user_id or public.is_admin());

-- ---------- Llaves de los lectores de puerta ----------
create table if not exists public.door_keys (
  key         text primary key,
  name        text not null default 'Puerta',
  created_at  timestamptz not null default now()
);
alter table public.door_keys enable row level security;
drop policy if exists "admin gestiona puertas" on public.door_keys;
create policy "admin gestiona puertas" on public.door_keys
  for all using (public.is_admin()) with check (public.is_admin());

-- ---------- Datos de la cuota en la ficha del cliente ----------
alter table public.profiles alter column sessions set default 0;
alter table public.profiles add column if not exists activity     text not null default '';
alter table public.profiles add column if not exists group_days   text not null default '';  -- ej. L-M, L-M-V, M-J
alter table public.profiles add column if not exists shift        text not null default '';  -- M (mañana) / T (tarde)
alter table public.profiles add column if not exists fee          numeric(8,2) not null default 0;
alter table public.profiles add column if not exists start_date   date;
alter table public.profiles add column if not exists next_payment date;
alter table public.profiles add column if not exists notes        text not null default '';

-- Fecha de hoy en España
create or replace function public.today_es()
returns date language sql stable as $$ select (now() at time zone 'Europe/Madrid')::date $$;

-- ---------- Bonos de sesiones con caducidad ----------
create table if not exists public.session_packs (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.profiles on delete cascade,
  amount      int  not null check (amount > 0),
  remaining   int  not null check (remaining >= 0),
  starts_on   date not null,
  expires_on  date not null,
  created_at  timestamptz not null default now()
);
alter table public.session_packs enable row level security;
drop policy if exists "bonos propios o admin" on public.session_packs;
create policy "bonos propios o admin" on public.session_packs
  for select using (auth.uid() = user_id or public.is_admin());
drop policy if exists "admin gestiona bonos" on public.session_packs;
create policy "admin gestiona bonos" on public.session_packs
  for all using (public.is_admin()) with check (public.is_admin());

-- ---------- Pagos ----------
create table if not exists public.payments (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references public.profiles on delete cascade,
  amount       numeric(8,2) not null default 0,
  paid_on      date not null,
  period_to    date,
  note         text not null default '',
  created_at   timestamptz not null default now()
);
alter table public.payments enable row level security;
drop policy if exists "pagos propios o admin" on public.payments;
create policy "pagos propios o admin" on public.payments
  for select using (auth.uid() = user_id or public.is_admin());
drop policy if exists "admin gestiona pagos" on public.payments;
create policy "admin gestiona pagos" on public.payments
  for all using (public.is_admin()) with check (public.is_admin());

-- Sesiones válidas hoy (suma de bonos activos)
create or replace function public.available_sessions(p_user uuid)
returns int language sql stable security definer set search_path = public as $$
  select coalesce(sum(remaining), 0)::int from session_packs
  where user_id = p_user and starts_on <= today_es() and expires_on >= today_es();
$$;

-- Al día / Vence pronto (7 días) / Vencido / Sin cuota
create or replace function public.pay_status(p_next date)
returns text language sql stable as $$
  select case when p_next is null then 'sin_cuota'
              when p_next < today_es() then 'vencido'
              when p_next <= today_es() + 7 then 'vence_pronto'
              else 'al_dia' end;
$$;

-- Pasa al sistema de bonos las sesiones que ya tenía cada cliente (válidas 1 mes desde hoy)
insert into public.session_packs (user_id, amount, remaining, starts_on, expires_on)
select p.id, p.sessions, p.sessions, today_es(), (today_es() + interval '1 month' - interval '1 day')::date
from public.profiles p
where p.sessions > 0 and not exists (select 1 from public.session_packs s where s.user_id = p.id);
update public.profiles set sessions = 0 where sessions <> 0;

-- El cliente pulsa ENTRAR: genera un QR válido 20 segundos
create or replace function public.generate_qr()
returns json language plpgsql security definer set search_path = public as $$
declare
  v_sessions int;
  v_token text;
  v_exp timestamptz := now() + interval '20 seconds';
begin
  if auth.uid() is null then raise exception 'no_autenticado'; end if;
  v_sessions := available_sessions(auth.uid());
  if v_sessions <= 0 then
    return json_build_object('ok', false, 'reason', 'sin_sesiones');
  end if;
  delete from qr_tokens where user_id = auth.uid() and used_at is null;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into qr_tokens (token, user_id, expires_at) values (v_token, auth.uid(), v_exp);
  return json_build_object('ok', true, 'token', v_token, 'expires_at', v_exp, 'sessions', v_sessions);
end $$;
revoke all on function public.generate_qr() from public, anon;
grant execute on function public.generate_qr() to authenticated;

-- El lector de la puerta comprueba el QR: si vale, descuenta 1 sesión del bono que caduca antes
create or replace function public.validate_qr(p_token text, p_door_key text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_door door_keys%rowtype;
  v_tok  qr_tokens%rowtype;
  v_prof profiles%rowtype;
  v_pack bigint;
begin
  select * into v_door from door_keys where key = p_door_key;
  if not found then return json_build_object('ok', false, 'reason', 'lector_no_autorizado'); end if;

  select * into v_tok from qr_tokens where token = p_token for update;
  if not found then return json_build_object('ok', false, 'reason', 'qr_no_valido'); end if;
  if v_tok.used_at is not null then return json_build_object('ok', false, 'reason', 'qr_ya_usado'); end if;
  if v_tok.expires_at < now() then return json_build_object('ok', false, 'reason', 'qr_caducado'); end if;

  select * into v_prof from profiles where id = v_tok.user_id for update;
  select id into v_pack from session_packs
    where user_id = v_prof.id and remaining > 0 and starts_on <= today_es() and expires_on >= today_es()
    order by expires_on, id limit 1 for update;
  if v_pack is null then
    return json_build_object('ok', false, 'reason', 'sin_sesiones',
      'name', v_prof.first_name || ' ' || v_prof.last_name);
  end if;

  update qr_tokens set used_at = now() where token = p_token;
  update session_packs set remaining = remaining - 1 where id = v_pack;
  insert into entries (user_id, door) values (v_prof.id, v_door.name);
  delete from qr_tokens where expires_at < now() - interval '1 day';

  return json_build_object('ok', true,
    'name', v_prof.first_name || ' ' || v_prof.last_name,
    'remaining', available_sessions(v_prof.id));
end $$;
revoke all on function public.validate_qr(text, text) from public;
grant execute on function public.validate_qr(text, text) to anon, authenticated;

-- El jefe añade un bono de sesiones con fecha de inicio y de caducidad
drop function if exists public.add_sessions(uuid, int);
create or replace function public.add_sessions(p_user uuid, p_amount int, p_from date, p_to date)
returns int language plpgsql security definer set search_path = public as $$
begin
  if not public.can_manage() then raise exception 'sin_permiso'; end if;
  if p_amount <= 0 then raise exception 'cantidad_no_valida'; end if;
  if p_to < p_from then raise exception 'fechas_no_validas'; end if;
  insert into session_packs (user_id, amount, remaining, starts_on, expires_on)
  values (p_user, p_amount, p_amount, p_from, p_to);
  return available_sessions(p_user);
end $$;
grant execute on function public.add_sessions(uuid, int, date, date) to authenticated;

-- Datos extra de cada pago (para el historial)
alter table public.payments add column if not exists method   text not null default 'efectivo';
alter table public.payments add column if not exists sessions int  not null default 0;
alter table public.payments add column if not exists concept  text not null default '';
create index if not exists payments_paid_on on public.payments (paid_on);

-- El jefe registra un pago: renueva la cuota y, si quiere, añade el bono de sesiones
drop function if exists public.record_payment(uuid, numeric, date, date, int, date, text);
create or replace function public.record_payment(p_user uuid, p_amount numeric, p_paid_on date,
  p_period_to date, p_sessions int, p_sessions_from date, p_note text default '', p_method text default 'efectivo')
returns json language plpgsql security definer set search_path = public as $$
declare v_concept text;
begin
  if not public.can_manage() then raise exception 'sin_permiso'; end if;
  if p_amount < 0 then raise exception 'importe_no_valido'; end if;
  select coalesce(nullif(activity, ''), 'Cuota') || coalesce(' ' || nullif(group_days, ''), '') into v_concept from profiles where id = p_user;
  insert into payments (user_id, amount, paid_on, period_to, note, method, sessions, concept)
  values (p_user, coalesce(p_amount, 0), coalesce(p_paid_on, today_es()), p_period_to, coalesce(p_note, ''),
          coalesce(nullif(p_method, ''), 'efectivo'), greatest(coalesce(p_sessions, 0), 0), coalesce(v_concept, 'Cuota'));
  update profiles set next_payment = p_period_to,
    start_date = coalesce(start_date, coalesce(p_sessions_from, p_paid_on, today_es()))
  where id = p_user;
  if coalesce(p_sessions, 0) > 0 then
    insert into session_packs (user_id, amount, remaining, starts_on, expires_on)
    -- las sesiones valen hasta el día antes del siguiente pago
    values (p_user, p_sessions, p_sessions, coalesce(p_sessions_from, today_es()),
            greatest(coalesce(p_sessions_from, today_es()), p_period_to - 1));
  end if;
  return json_build_object('ok', true, 'sessions', available_sessions(p_user));
end $$;
grant execute on function public.record_payment(uuid, numeric, date, date, int, date, text, text) to authenticated;

-- Lista de clientes para el panel del jefe
drop function if exists public.admin_users();
create or replace function public.admin_users()
returns table (id uuid, first_name text, last_name text, phone text, email text, is_admin boolean,
  created_at timestamptz, activity text, group_days text, shift text, fee numeric, start_date date,
  next_payment date, notes text, sessions int, sessions_until date, pay_status text, last_entry timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.first_name, p.last_name, p.phone, p.email, p.is_admin, p.created_at,
         p.activity, p.group_days, p.shift, p.fee, p.start_date, p.next_payment, p.notes,
         available_sessions(p.id),
         (select max(expires_on) from session_packs s where s.user_id = p.id and s.remaining > 0
            and s.starts_on <= today_es() and s.expires_on >= today_es()),
         pay_status(p.next_payment),
         (select max(e.created_at) from entries e where e.user_id = p.id)
  from profiles p
  where public.can_manage()
  order by p.created_at desc;
$$;
grant execute on function public.admin_users() to authenticated;

-- Lo que ve el cliente en su Home
create or replace function public.my_status()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'sessions', available_sessions(auth.uid()),
    'next_expiry', (select min(expires_on) from session_packs s where s.user_id = auth.uid()
                     and s.remaining > 0 and s.starts_on <= today_es() and s.expires_on >= today_es()),
    'next_payment', (select next_payment from profiles where id = auth.uid()),
    'pay_status', (select pay_status(next_payment) from profiles where id = auth.uid()),
    'valid_until', (select max(expires_on) from session_packs s where s.user_id = auth.uid()
                     and s.remaining > 0 and s.starts_on <= today_es() and s.expires_on >= today_es()),
    'pending_bookings', (select count(*) from bookings b join classes k on k.id = b.class_id
                     where b.user_id = auth.uid() and k.starts_at > now()),
    'server_now', floor(extract(epoch from now()) * 1000));
$$;
grant execute on function public.my_status() to authenticated;

-- ---------- Clases y reservas ----------
create table if not exists public.classes (
  id            bigint generated always as identity primary key,
  title         text not null,
  description   text not null default '',
  coach         text not null default '',
  starts_at     timestamptz not null,
  duration_min  int not null default 60,
  capacity      int not null default 20,
  created_at    timestamptz not null default now()
);
alter table public.classes enable row level security;
drop policy if exists "todos ven clases" on public.classes;
create policy "todos ven clases" on public.classes for select using (auth.role() = 'authenticated');
drop policy if exists "admin gestiona clases" on public.classes;
create policy "admin gestiona clases" on public.classes
  for all using (public.is_admin()) with check (public.is_admin());

create table if not exists public.bookings (
  class_id    bigint not null references public.classes on delete cascade,
  user_id     uuid   not null references public.profiles on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (class_id, user_id)
);
alter table public.bookings enable row level security;
drop policy if exists "reservas propias o admin" on public.bookings;
create policy "reservas propias o admin" on public.bookings
  for select using (auth.uid() = user_id or public.is_admin());
-- El cliente puede cancelar hasta 2 horas antes de que empiece la clase; el jefe, siempre
drop policy if exists "cancelar reserva propia" on public.bookings;
create policy "cancelar reserva propia" on public.bookings
  for delete using (
    public.is_admin()
    or (auth.uid() = user_id
        and exists (select 1 from public.classes c
                    where c.id = class_id and c.starts_at >= now() + interval '2 hours')));

-- Clases de un rango de fechas con plazas ocupadas y si estoy apuntado
create or replace function public.get_classes(p_from timestamptz, p_to timestamptz)
returns table (id bigint, title text, description text, coach text, starts_at timestamptz,
               duration_min int, capacity int, booked int, mine boolean)
language sql stable security definer set search_path = public as $$
  select c.id, c.title, c.description, c.coach, c.starts_at, c.duration_min, c.capacity,
         (select count(*)::int from bookings b where b.class_id = c.id),
         exists (select 1 from bookings b where b.class_id = c.id and b.user_id = auth.uid())
  from classes c
  where c.starts_at >= p_from and c.starts_at < p_to and auth.uid() is not null
  order by c.starts_at;
$$;
grant execute on function public.get_classes(timestamptz, timestamptz) to authenticated;

-- Apuntarse a una clase (comprueba plazas)
create or replace function public.book_class(p_class bigint)
returns json language plpgsql security definer set search_path = public as $$
declare c classes%rowtype; n int; v_avail int; v_until date; v_pending int;
begin
  if auth.uid() is null then raise exception 'no_autenticado'; end if;
  select * into c from classes where id = p_class for update;
  if not found then return json_build_object('ok', false, 'reason', 'no_existe'); end if;
  if c.starts_at < now() then return json_build_object('ok', false, 'reason', 'ya_empezo'); end if;
  if exists (select 1 from bookings where class_id = p_class and user_id = auth.uid()) then
    return json_build_object('ok', true);
  end if;
  -- Solo pueden reservar clientes con sesiones activas (el jefe puede siempre)
  if not is_admin() then
    v_avail := available_sessions(auth.uid());
    if v_avail <= 0 then return json_build_object('ok', false, 'reason', 'sin_sesiones'); end if;
    -- Las sesiones tienen que seguir válidas el día de la clase
    select max(expires_on) into v_until from session_packs
      where user_id = auth.uid() and remaining > 0 and starts_on <= today_es() and expires_on >= today_es();
    if (c.starts_at at time zone 'Europe/Madrid')::date > v_until then
      return json_build_object('ok', false, 'reason', 'caducan_antes');
    end if;
    -- No más reservas pendientes que sesiones disponibles
    select count(*) into v_pending from bookings b join classes k on k.id = b.class_id
      where b.user_id = auth.uid() and k.starts_at > now();
    if v_pending >= v_avail then return json_build_object('ok', false, 'reason', 'max_reservas'); end if;
  end if;
  select count(*) into n from bookings where class_id = p_class;
  if n >= c.capacity then return json_build_object('ok', false, 'reason', 'completa'); end if;
  insert into bookings (class_id, user_id) values (p_class, auth.uid()) on conflict do nothing;
  return json_build_object('ok', true);
end $$;
grant execute on function public.book_class(bigint) to authenticated;

-- ---------- Notificaciones (mensaje + imagen) ----------
create table if not exists public.notifications (
  id          bigint generated always as identity primary key,
  title       text not null,
  body        text not null default '',
  image_url   text,
  user_id     uuid references public.profiles on delete cascade, -- null = para todos
  created_at  timestamptz not null default now()
);
alter table public.notifications enable row level security;
drop policy if exists "ver mis avisos" on public.notifications;
create policy "ver mis avisos" on public.notifications
  for select using (user_id is null or user_id = auth.uid() or public.is_admin());
drop policy if exists "admin gestiona avisos" on public.notifications;
create policy "admin gestiona avisos" on public.notifications
  for all using (public.is_admin()) with check (public.is_admin());

-- ---------- Contenido de Nutrición y Entreno Personal ----------
create table if not exists public.pages (
  slug        text primary key,
  content     text not null default '',
  updated_at  timestamptz not null default now()
);
alter table public.pages enable row level security;
drop policy if exists "todos leen paginas" on public.pages;
create policy "todos leen paginas" on public.pages for select using (auth.role() = 'authenticated');
drop policy if exists "admin edita paginas" on public.pages;
create policy "admin edita paginas" on public.pages
  for all using (public.is_admin()) with check (public.is_admin());
insert into public.pages (slug, content) values
  ('nutricion', 'Aquí pondremos los consejos y planes de nutrición de GymReto.'),
  ('entreno',   'Entrenamiento personal 1 a 1. Pregunta en recepción para reservar tu sesión.')
on conflict (slug) do nothing;

-- ---------- Imágenes de los avisos ----------
insert into storage.buckets (id, name, public) values ('avisos', 'avisos', true)
on conflict (id) do nothing;
drop policy if exists "admin sube imagenes" on storage.objects;
create policy "admin sube imagenes" on storage.objects
  for insert to authenticated with check (bucket_id = 'avisos' and public.is_admin());
drop policy if exists "imagenes publicas" on storage.objects;
create policy "imagenes publicas" on storage.objects
  for select using (bucket_id = 'avisos');

-- ---------- Permisos de acceso a la API (por si el proyecto no los da automáticamente) ----------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on public.qr_tokens from anon, authenticated;
grant execute on function public.validate_qr(text, text) to anon, authenticated;
grant execute on function public.generate_qr(), public.add_sessions(uuid, int, date, date), public.get_classes(timestamptz, timestamptz),
  public.book_class(bigint), public.ensure_profile(), public.is_admin() to authenticated;

-- =====================================================================
-- DESPUÉS de registrarte tú en la app, ejecuta esto con tu correo
-- para convertirte en jefe (administrador):
--
--   update public.profiles set is_admin = true where email = 'TU_CORREO';
-- =====================================================================

-- =====================================================================
-- Avisos automáticos (cada día a las 9:00): sesiones que caducan y cuotas que vencen
-- =====================================================================
alter table public.notifications add column if not exists auto_key text;
create unique index if not exists notifications_auto_key on public.notifications (auto_key);

-- El jefe no tiene límites: no recibe avisos de sesiones ni de cuota
create or replace function public.daily_notices()
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; k int;
begin
  -- Sesiones que caducan hoy (y aún quedan)
  insert into notifications (title, body, user_id, auto_key)
  select 'Tus sesiones caducan hoy',
         'Hoy es el último día para usar tus ' || sum(s.remaining) || ' sesiones. Pasa por recepción para renovar tu bono.',
         s.user_id, 'cad:' || s.user_id || ':' || today_es()
  from session_packs s join profiles p on p.id = s.user_id and not p.is_admin
  where s.expires_on = today_es() and s.remaining > 0 and s.starts_on <= today_es()
  group by s.user_id
  on conflict (auto_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Sesiones que caducan en 3 días
  insert into notifications (title, body, user_id, auto_key)
  select 'Tus sesiones caducan pronto',
         'Te quedan ' || sum(s.remaining) || ' sesiones que caducan el ' || to_char(today_es() + 3, 'DD/MM') || '. ¡Aprovéchalas!',
         s.user_id, 'cad3:' || s.user_id || ':' || (today_es() + 3)
  from session_packs s join profiles p on p.id = s.user_id and not p.is_admin
  where s.expires_on = today_es() + 3 and s.remaining > 0 and s.starts_on <= today_es()
  group by s.user_id
  on conflict (auto_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Cuota: 5 días antes, el día que vence, y 3 y 15 días después si sigue sin pagar
  insert into notifications (title, body, user_id, auto_key)
  select m.title, m.body, p.id, m.k || ':' || p.id || ':' || p.next_payment
  from profiles p
  cross join lateral (select 'Tu cuota de ' || coalesce(nullif(p.activity, ''), 'GymReto') as cuota, to_char(p.next_payment, 'DD/MM') as dia) c
  cross join lateral (values
    ( 5,  'pago5',   'Tu cuota vence en 5 días', c.cuota || ' vence el ' || c.dia || '. Recuerda pagarla en recepción.'),
    ( 0,  'pago',    'Hoy vence tu cuota',       c.cuota || ' vence hoy. Puedes pagarla en recepción.'),
    (-3,  'pago+3',  'Tu cuota está vencida',    c.cuota || ' venció el ' || c.dia || '. Pasa por recepción para renovarla y seguir entrenando.'),
    (-15, 'pago+15', 'Tu cuota sigue vencida',   c.cuota || ' venció el ' || c.dia || ', hace 15 días. Pasa por recepción para renovarla. ¡Te esperamos!')
  ) as m(dias, k, title, body)
  where p.next_payment = today_es() + m.dias and not p.is_admin
  on conflict (auto_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Libera las plazas de reservas futuras de clientes que se han quedado sin sesiones
  with gone as (
    delete from bookings b using classes cl, profiles p
    where cl.id = b.class_id and p.id = b.user_id and not p.is_admin and cl.starts_at > now()
      and not exists (select 1 from session_packs s where s.user_id = b.user_id and s.remaining > 0
                      and s.starts_on <= today_es() and s.expires_on >= today_es())
    returning b.user_id, cl.title, cl.starts_at)
  insert into notifications (title, body, user_id, auto_key)
  select 'Reserva cancelada',
         'Se ha cancelado tu reserva de ' || string_agg(title || ' (' || to_char(starts_at at time zone 'Europe/Madrid', 'DD/MM HH24:MI') || ')', ', ')
           || ' porque no tienes sesiones activas. Pasa por recepción para renovar y vuelve a reservar.',
         user_id, 'libera:' || user_id || ':' || today_es()
  from gone group by user_id
  on conflict (auto_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Borra avisos automáticos de hace más de 60 días
  delete from notifications where auto_key is not null and created_at < now() - interval '60 days';
  return n;
end $$;
revoke all on function public.daily_notices() from public, anon, authenticated;

-- Programa la tarea diaria (8:00 UTC = 9:00 en España en invierno)
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('gymreto-avisos-diarios', '0 8 * * *', 'select public.daily_notices()');
  perform public.daily_notices();
exception when others then
  raise notice 'No se pudo programar la tarea diaria: %', sqlerrm;
end $$;

-- =====================================================================
-- Avisos también por correo (Resend o Brevo)
-- =====================================================================
do $$ begin
  create extension if not exists pg_net;
exception when others then raise notice 'pg_net no disponible: %', sqlerrm; end $$;

-- Ajustes privados (nadie los puede leer desde la app)
create table if not exists public.app_settings (
  key   text primary key,
  value text not null default ''
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;

create or replace function public.setting(p_key text)
returns text language sql stable security definer set search_path = public as $$
  select value from app_settings where key = p_key;
$$;
revoke all on function public.setting(text) from public, anon, authenticated;

-- Envía un correo con Resend o Brevo (el que esté configurado)
drop function if exists public.send_email(text, text, text, text, text);
create or replace function public.send_email(p_to text, p_name text, p_subject text, p_text text, p_image text default null,
  p_file_name text default null, p_file_b64 text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_key text := setting('brevo_api_key'); v_resend text := setting('resend_api_key');
        v_from text := setting('email_from');
        v_name text := coalesce(nullif(setting('email_from_name'), ''), 'GymReto');
        v_html text;
begin
  if (coalesce(v_key, '') = '' and coalesce(v_resend, '') = '') or coalesce(v_from, '') = '' or coalesce(p_to, '') = '' then return false; end if;
  v_html := '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;background:#0a0a0a;color:#f5f5f5;padding:24px;border-radius:14px">'
    || '<h2 style="color:#ffc400;margin:0 0 12px">' || replace(replace(p_subject, '<', '&lt;'), '>', '&gt;') || '</h2>'
    || coalesce('<img src="' || p_image || '" style="max-width:100%;border-radius:10px;margin-bottom:12px">', '')
    || '<p style="font-size:16px;line-height:1.5">' || replace(replace(replace(p_text, '<', '&lt;'), '>', '&gt;'), E'\n', '<br>') || '</p>'
    || coalesce('<p><a href="' || nullif(setting('app_url'), '') || '" style="display:inline-block;background:#ffc400;color:#0a0a0a;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:bold">Abrir GymReto</a></p>', '')
    || '<p style="color:#888;font-size:12px;margin-top:24px">GymReto</p></div>';
  -- Resend (si hay clave de Resend)
  if coalesce(v_resend, '') <> '' then
    perform net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Authorization', 'Bearer ' || v_resend, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'from', v_name || ' <' || v_from || '>',
        'to', jsonb_build_array(p_to),
        'subject', p_subject,
        'html', v_html)
        || case when p_file_b64 is not null then jsonb_build_object('attachments',
             jsonb_build_array(jsonb_build_object('filename', p_file_name, 'content', p_file_b64))) else '{}'::jsonb end);
    return true;
  end if;
  -- Brevo
  perform net.http_post(
    url := 'https://api.brevo.com/v3/smtp/email',
    headers := jsonb_build_object('api-key', v_key, 'Content-Type', 'application/json', 'accept', 'application/json'),
    body := jsonb_build_object(
      'sender', jsonb_build_object('email', v_from, 'name', coalesce(nullif(setting('email_from_name'), ''), 'GymReto')),
      'to', jsonb_build_array(jsonb_build_object('email', p_to, 'name', coalesce(nullif(p_name, ''), p_to))),
      'subject', p_subject,
      'htmlContent', v_html)
      || case when p_file_b64 is not null then jsonb_build_object('attachment',
           jsonb_build_array(jsonb_build_object('name', p_file_name, 'content', p_file_b64))) else '{}'::jsonb end);
  return true;
exception when others then
  raise notice 'No se pudo enviar el correo: %', sqlerrm;
  return false;
end $$;
revoke all on function public.send_email(text, text, text, text, text, text, text) from public, anon, authenticated;

-- Cada aviso automático (y los avisos del jefe a un cliente concreto) se envía también por correo
create or replace function public.notify_by_email()
returns trigger language plpgsql security definer set search_path = public as $$
declare p profiles%rowtype;
begin
  if new.user_id is null then return new; end if;
  if new.auto_key is null and coalesce(setting('email_admin_notices'), 'si') <> 'si' then return new; end if;
  select * into p from profiles where id = new.user_id;
  perform send_email(p.email, p.first_name || ' ' || p.last_name, new.title, new.body, new.image_url);
  return new;
end $$;
drop trigger if exists notifications_email on public.notifications;
create trigger notifications_email after insert on public.notifications
  for each row execute function public.notify_by_email();

-- =====================================================================
-- QR firmado (funciona sin internet) y lector de puerta sin conexión
-- El QR es: GR1.<id usuario>.<ventana de 10 s>.<firma>
-- =====================================================================
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

alter table public.profiles add column if not exists qr_secret text not null
  default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');

create table if not exists public.qr_uses (
  user_id uuid not null references public.profiles on delete cascade,
  win     bigint not null,
  primary key (user_id, win)
);
alter table public.qr_uses enable row level security;
revoke all on public.qr_uses from anon, authenticated;

create or replace function public.qr_sig(p_secret text, p_user uuid, p_win bigint)
returns text language sql immutable set search_path = public, extensions as $$
  select substr(encode(extensions.hmac(p_user::text || '.' || p_win::text, p_secret, 'sha256'), 'hex'), 1, 20);
$$;
revoke all on function public.qr_sig(text, uuid, bigint) from public, anon, authenticated;

-- Registra una entrada (online o sincronizada desde el lector sin conexión)
create or replace function public.door_checkin(p_user uuid, p_win bigint, p_door text, p_at timestamptz)
returns json language plpgsql security definer set search_path = public as $$
declare v_prof profiles%rowtype; v_pack bigint; v_day date := (p_at at time zone 'Europe/Madrid')::date;
begin
  select * into v_prof from profiles where id = p_user for update;
  if not found then return json_build_object('ok', false, 'reason', 'qr_no_valido'); end if;
  insert into qr_uses (user_id, win) values (p_user, p_win) on conflict do nothing;
  if not found then
    return json_build_object('ok', false, 'reason', 'qr_ya_usado', 'name', v_prof.first_name || ' ' || v_prof.last_name);
  end if;
  -- Si ya entró hace menos de 2 minutos no se cobra otra vez (vuelve a abrir)
  if exists (select 1 from entries where user_id = p_user and created_at between p_at - interval '2 minutes' and p_at + interval '2 minutes') then
    return json_build_object('ok', true, 'again', true, 'name', v_prof.first_name || ' ' || v_prof.last_name,
      'remaining', available_sessions(p_user));
  end if;
  -- Sin cuota activa (vencida o sin cuota): no entra (el jefe sí)
  if not v_prof.is_admin and pay_status(v_prof.next_payment) in ('vencido', 'sin_cuota') then
    return json_build_object('ok', false, 'reason',
      case when v_prof.next_payment is null then 'sin_cuota' else 'cuota_vencida' end,
      'name', v_prof.first_name || ' ' || v_prof.last_name);
  end if;
  -- El jefe entra siempre y no gasta sesiones
  if not v_prof.is_admin then
    select id into v_pack from session_packs
      where user_id = p_user and remaining > 0 and starts_on <= v_day and expires_on >= v_day
      order by expires_on, id limit 1 for update;
    if v_pack is null then
      return json_build_object('ok', false, 'reason', 'sin_sesiones', 'name', v_prof.first_name || ' ' || v_prof.last_name);
    end if;
    update session_packs set remaining = remaining - 1 where id = v_pack;
  end if;
  insert into entries (user_id, door, created_at) values (p_user, p_door, p_at);
  delete from qr_uses where win < (extract(epoch from now()) / 10)::bigint - 60480; -- guarda 1 semana
  return json_build_object('ok', true, 'name', v_prof.first_name || ' ' || v_prof.last_name,
    'remaining', available_sessions(p_user));
end $$;
revoke all on function public.door_checkin(uuid, bigint, text, timestamptz) from public, anon, authenticated;

-- El lector comprueba un QR: acepta el QR firmado (GR1.…) y el antiguo
create or replace function public.validate_qr(p_token text, p_door_key text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_door door_keys%rowtype; v_tok qr_tokens%rowtype; v_prof profiles%rowtype; v_pack bigint;
  v_parts text[]; v_user uuid; v_win bigint; v_now bigint := floor(extract(epoch from now()) / 10);
begin
  select * into v_door from door_keys where key = p_door_key;
  if not found then return json_build_object('ok', false, 'reason', 'lector_no_autorizado'); end if;

  if p_token like 'GR1.%' then
    v_parts := string_to_array(p_token, '.');
    if array_length(v_parts, 1) <> 4 then return json_build_object('ok', false, 'reason', 'qr_no_valido'); end if;
    begin v_user := v_parts[2]::uuid; v_win := v_parts[3]::bigint;
    exception when others then return json_build_object('ok', false, 'reason', 'qr_no_valido'); end;
    select * into v_prof from profiles where id = v_user;
    if not found or qr_sig(v_prof.qr_secret, v_user, v_win) <> v_parts[4] then
      return json_build_object('ok', false, 'reason', 'qr_no_valido');
    end if;
    if abs(v_win - v_now) > 3 then return json_build_object('ok', false, 'reason', 'qr_caducado'); end if;
    return door_checkin(v_user, v_win, v_door.name, now());
  end if;

  -- QR antiguo (por compatibilidad)
  select * into v_tok from qr_tokens where token = p_token for update;
  if not found then return json_build_object('ok', false, 'reason', 'qr_no_valido'); end if;
  if v_tok.used_at is not null then return json_build_object('ok', false, 'reason', 'qr_ya_usado'); end if;
  if v_tok.expires_at < now() then return json_build_object('ok', false, 'reason', 'qr_caducado'); end if;
  update qr_tokens set used_at = now() where token = p_token;
  return door_checkin(v_tok.user_id, -extract(epoch from now())::bigint, v_door.name, now());
end $$;
revoke all on function public.validate_qr(text, text) from public;
grant execute on function public.validate_qr(text, text) to anon, authenticated;

-- Lista para que el lector funcione sin conexión (solo con la llave del lector)
create or replace function public.door_roster(p_door_key text)
returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from door_keys where key = p_door_key) then return null; end if;
  return (select coalesce(json_agg(json_build_object(
      'u', p.id, 'n', p.first_name || ' ' || p.last_name, 'k', p.qr_secret,
      's', case when p.is_admin then 9999 else available_sessions(p.id) end, -- el jefe no tiene límite
      'v', case when not p.is_admin and pay_status(p.next_payment) in ('vencido', 'sin_cuota') then pay_status(p.next_payment) end,
      'l', (select max(e.created_at) from entries e where e.user_id = p.id))), '[]'::json)
    from profiles p where p.is_admin or available_sessions(p.id) > 0);
end $$;
revoke all on function public.door_roster(text) from public;
grant execute on function public.door_roster(text) to anon, authenticated;

-- El lector envía las entradas que registró sin conexión
create or replace function public.door_sync(p_door_key text, p_items jsonb)
returns json language plpgsql security definer set search_path = public as $$
declare v_door door_keys%rowtype; it jsonb; v_prof profiles%rowtype; v_at timestamptz; n int := 0; r json;
begin
  select * into v_door from door_keys where key = p_door_key;
  if not found then return json_build_object('ok', false, 'reason', 'lector_no_autorizado'); end if;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    begin
      select * into v_prof from profiles where id = (it->>'u')::uuid;
      if not found or qr_sig(v_prof.qr_secret, v_prof.id, (it->>'w')::bigint) <> it->>'s' then continue; end if;
      v_at := to_timestamp((it->>'t')::bigint / 1000.0);
      if abs((it->>'w')::bigint - floor(extract(epoch from v_at) / 10)) > 6 or v_at > now() + interval '5 minutes' then continue; end if;
      r := door_checkin(v_prof.id, (it->>'w')::bigint, v_door.name || ' (sin conexión)', v_at);
      n := n + 1;
    exception when others then continue; end;
  end loop;
  return json_build_object('ok', true, 'synced', n);
end $$;
revoke all on function public.door_sync(text, jsonb) from public;
grant execute on function public.door_sync(text, jsonb) to anon, authenticated;

-- El cliente recibe su clave para generar el QR en el móvil
create or replace function public.my_qr_secret()
returns text language sql stable security definer set search_path = public as $$
  select qr_secret from profiles where id = auth.uid();
$$;
revoke all on function public.my_qr_secret() from public, anon;
grant execute on function public.my_qr_secret() to authenticated;


-- =====================================================================
-- Historial de pagos: resumen mensual por correo (día 1 de cada mes, con Excel adjunto)
-- =====================================================================
-- (payments_csv, el contenido del Excel, está definida al final del archivo)
create or replace function public.monthly_payments_report()
returns int language plpgsql security definer set search_path = public as $$
declare v_from date := (date_trunc('month', today_es()) - interval '1 month')::date;
        v_to date := date_trunc('month', today_es())::date;
        v_csv text; v_total numeric; v_n int; v_b64 text; a record; sent int := 0;
        v_mes text := to_char(v_from, 'MM-YYYY');
begin
  select coalesce(sum(amount), 0), count(*) into v_total, v_n from payments where paid_on >= v_from and paid_on < v_to;
  v_csv := payments_csv(v_from, v_to);
  v_b64 := replace(encode(convert_to(chr(65279) || v_csv, 'UTF8'), 'base64'), E'\n', '');
  for a in select email, first_name from profiles where is_admin and email <> '' loop
    perform send_email(a.email, a.first_name, 'Pagos de ' || v_mes,
      'Resumen de ' || v_mes || ': ' || v_n || ' pagos, total ' || replace(to_char(v_total, 'FM9999990.00'), '.', ',') || ' €.' ||
      E'\nTienes el detalle en el archivo adjunto (se abre con Excel) y en el panel, en Pagos.',
      null, 'pagos-' || v_mes || '.csv', v_b64);
    sent := sent + 1;
  end loop;
  return sent;
end $$;
revoke all on function public.monthly_payments_report() from public, anon, authenticated;

do $$
begin
  perform cron.schedule('gymreto-pagos-mensual', '0 7 1 * *', 'select public.monthly_payments_report()');
exception when others then
  raise notice 'No se pudo programar el resumen mensual: %', sqlerrm;
end $$;


-- =====================================================================
-- Borrar clientes conservando siempre su historial de pagos
-- =====================================================================
-- El pago guarda el nombre y el teléfono: así sigue en el historial cuando el cliente ya no existe
alter table public.payments add column if not exists client_name  text not null default '';
alter table public.payments add column if not exists client_phone text not null default '';
alter table public.payments alter column user_id drop not null;
alter table public.payments drop constraint if exists payments_user_id_fkey;
alter table public.payments add constraint payments_user_id_fkey
  foreign key (user_id) references public.profiles on delete set null;

-- Cuentas borradas (solo las ve el jefe)
create table if not exists public.deleted_accounts (
  id          bigint generated always as identity primary key,
  name        text not null default '',
  phone       text not null default '',
  deleted_by  text not null default 'jefe',   -- 'cliente' o 'jefe'
  seen        boolean not null default false, -- el jefe ya ha visto el aviso
  created_at  timestamptz not null default now()
);
alter table public.deleted_accounts enable row level security;
drop policy if exists "admin ve cuentas borradas" on public.deleted_accounts;
create policy "admin ve cuentas borradas" on public.deleted_accounts
  for all using (public.is_admin()) with check (public.is_admin());
revoke all on public.deleted_accounts from anon;
grant select, update, delete on public.deleted_accounts to authenticated;

-- Pase lo que pase (jefe, cliente o borrado a mano en Supabase), antes de borrar se guardan los datos en sus pagos
create or replace function public.before_profile_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text := trim(old.first_name || ' ' || old.last_name);
        v_self boolean := coalesce(auth.uid() = old.id, false);
begin
  update payments set client_name = v_name, client_phone = old.phone where user_id = old.id;
  insert into deleted_accounts (name, phone, deleted_by, seen)
  values (v_name, old.phone, case when v_self then 'cliente' else 'jefe' end, not v_self);
  -- Si se ha borrado el propio cliente, aviso al jefe (en la app y por correo)
  if v_self then
    insert into notifications (title, body, user_id, auto_key)
    select 'Un cliente ha borrado su cuenta',
           v_name || coalesce(' (' || nullif(old.phone, '') || ')', '') || ' ha borrado su cuenta de GymReto. Su historial de pagos se conserva en el panel, en Pagos.',
           p.id, 'baja:' || old.id || ':' || p.id
    from profiles p where p.is_admin and p.id <> old.id
    on conflict (auto_key) do nothing;
  end if;
  return old;
end $$;
revoke all on function public.before_profile_delete() from public, anon, authenticated;
drop trigger if exists profiles_before_delete on public.profiles;
create trigger profiles_before_delete before delete on public.profiles
  for each row execute function public.before_profile_delete();

-- El jefe borra a un cliente
create or replace function public.admin_delete_client(p_user uuid)
returns json language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'solo_admin'; end if;
  if exists (select 1 from profiles where id = p_user and is_admin) then
    return json_build_object('ok', false, 'reason', 'es_jefe');
  end if;
  delete from auth.users where id = p_user;
  return json_build_object('ok', found);
end $$;
revoke all on function public.admin_delete_client(uuid) from public, anon;
grant execute on function public.admin_delete_client(uuid) to authenticated;

-- El cliente borra su propia cuenta (el jefe no puede, para no quedarse sin panel)
create or replace function public.delete_my_account()
returns json language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'no_autenticado'; end if;
  if public.is_admin() then return json_build_object('ok', false, 'reason', 'es_jefe'); end if;
  -- Solo clientes: un login sin ficha de cliente (por ejemplo, un puesto) no se puede borrar solo
  if not exists (select 1 from profiles where id = auth.uid()) then return json_build_object('ok', false, 'reason', 'no_es_cliente'); end if;
  delete from auth.users where id = auth.uid();
  return json_build_object('ok', found);
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- El jefe borra una entrada del registro y, si quiere, devuelve la sesión al cliente
create or replace function public.admin_delete_entry(p_entry bigint, p_refund boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare e entries%rowtype; v_day date; v_pack bigint;
begin
  if not public.is_admin() then raise exception 'solo_admin'; end if;
  delete from entries where id = p_entry returning * into e;
  if not found then return json_build_object('ok', false, 'reason', 'no_existe'); end if;
  if p_refund then
    v_day := (e.created_at at time zone 'Europe/Madrid')::date;
    select id into v_pack from session_packs
      where user_id = e.user_id and remaining < amount and starts_on <= v_day and expires_on >= v_day
      order by expires_on, id limit 1 for update;
    if v_pack is not null then update session_packs set remaining = remaining + 1 where id = v_pack; end if;
  end if;
  return json_build_object('ok', true, 'refunded', v_pack is not null);
end $$;
revoke all on function public.admin_delete_entry(bigint, boolean) from public, anon;
grant execute on function public.admin_delete_entry(bigint, boolean) to authenticated;

-- El Excel mensual incluye también los pagos de clientes borrados
create or replace function public.payments_csv(p_from date, p_to date)
returns text language sql stable security definer set search_path = public as $$
  select 'Fecha;Cliente;Teléfono;Concepto;Sesiones;Método;Importe;Pagado hasta' || E'\r\n' ||
    coalesce(string_agg(
      to_char(pay.paid_on, 'DD/MM/YYYY') || ';' ||
      replace(coalesce(p.first_name || ' ' || p.last_name, pay.client_name || ' (borrado)'), ';', ',') || ';' ||
      replace(coalesce(p.phone, pay.client_phone), ';', ',') || ';' ||
      replace(pay.concept, ';', ',') || ';' || pay.sessions || ';' || pay.method || ';' ||
      replace(to_char(pay.amount, 'FM999990.00'), '.', ',') || ';' || coalesce(to_char(pay.period_to, 'DD/MM/YYYY'), ''),
      E'\r\n' order by pay.paid_on, coalesce(p.first_name, pay.client_name)), '') || E'\r\n;;;;;Total;' ||
    replace(to_char(coalesce(sum(pay.amount), 0), 'FM9999990.00'), '.', ',') || ';'
  from payments pay left join profiles p on p.id = pay.user_id
  where pay.paid_on >= p_from and pay.paid_on < p_to;
$$;
revoke all on function public.payments_csv(date, date) from public, anon, authenticated;

-- =====================================================================
-- Puestos (personal con login propio) y Vigilancia
-- =====================================================================

-- Qué puede hacer un puesto (además de registrar pagos, añadir sesiones y ver clientes con las funciones de arriba)
drop policy if exists "puestos ven bonos" on public.session_packs;
create policy "puestos ven bonos" on public.session_packs for select using ((select public.is_staff()));
drop policy if exists "puestos ven entradas" on public.entries;
create policy "puestos ven entradas" on public.entries for select using ((select public.is_staff()));
drop policy if exists "puestos ven reservas" on public.bookings;
create policy "puestos ven reservas" on public.bookings for select using ((select public.is_staff()));
drop policy if exists "puestos gestionan clases" on public.classes;
create policy "puestos gestionan clases" on public.classes
  for all using ((select public.is_staff())) with check ((select public.is_staff()));
drop policy if exists "puestos ven avisos" on public.notifications;
create policy "puestos ven avisos" on public.notifications for select using ((select public.is_staff()));
drop policy if exists "puestos envian avisos" on public.notifications;
create policy "puestos envian avisos" on public.notifications
  for insert with check ((select public.is_staff()) and auto_key is null);
drop policy if exists "puestos suben imagenes" on storage.objects;
create policy "puestos suben imagenes" on storage.objects
  for insert to authenticated with check (bucket_id = 'avisos' and (select public.is_staff()));

-- Datos de la cuota de un cliente (los puestos no pueden tocar nada más de la ficha)
create or replace function public.update_member(p_user uuid, p_activity text, p_fee numeric, p_notes text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not can_manage() then raise exception 'sin_permiso'; end if;
  if p_fee < 0 then raise exception 'importe_no_valido'; end if;
  update profiles set activity = coalesce(p_activity, ''), fee = coalesce(p_fee, 0), notes = coalesce(p_notes, '') where id = p_user;
end $$;

-- Apuntados a una clase
create or replace function public.class_attendees(p_class bigint)
returns table (first_name text, last_name text, phone text)
language sql stable security definer set search_path = public as $$
  select p.first_name, p.last_name, p.phone from bookings b join profiles p on p.id = b.user_id
  where b.class_id = p_class and can_manage() order by b.created_at;
$$;

-- ---------- Registro de operaciones: solo lo lee el jefe y nadie puede cambiarlo desde la app ----------
create table if not exists public.audit_log (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor        uuid,
  actor_name   text not null default '',
  actor_role   text not null,           -- puesto / jefe / cliente
  kind         text not null,           -- acceso / pagos / sesiones / clases / clientes / avisos / puestos / ajustes
  action       text not null,
  detail       text not null default '',
  client_name  text not null default ''
);
create index if not exists audit_log_at on public.audit_log (at desc);
create index if not exists audit_log_actor on public.audit_log (actor, at desc);
alter table public.audit_log enable row level security;
drop policy if exists "jefe ve registro" on public.audit_log;
create policy "jefe ve registro" on public.audit_log for select using (public.is_admin());
revoke insert, update, delete, truncate on public.audit_log, public.staff from anon, authenticated;
grant select on public.audit_log, public.staff to authenticated;

create or replace function public.client_name(p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select trim(first_name || ' ' || last_name) from profiles where id = p_user), '');
$$;

-- Apunta una operación si la hace el jefe o un puesto (lo que hacen los clientes o el sistema no se apunta aquí)
create or replace function public.audit(p_kind text, p_action text, p_detail text default '', p_client text default '')
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_name text; v_role text;
begin
  if v_uid is null then return; end if;
  select name, 'puesto' into v_name, v_role from staff where id = v_uid;
  if v_role is null then
    select trim(first_name || ' ' || last_name), 'jefe' into v_name, v_role from profiles where id = v_uid and is_admin;
  end if;
  if v_role is null then return; end if;
  insert into audit_log (actor, actor_name, actor_role, kind, action, detail, client_name)
  values (v_uid, v_name, v_role, p_kind, p_action, coalesce(p_detail, ''), coalesce(p_client, ''));
end $$;

-- ¿Viene de esta función de la API? (para no apuntar dos veces lo mismo ni las entradas que cobra el lector)
create or replace function public.via_rpc(variadic p_names text[])
returns boolean language sql stable set search_path = public as $$
  select coalesce(substring(current_setting('request.path', true) from '/rpc/([a-z_]+)$') = any (p_names), false);
$$;

create or replace function public.eur(n numeric) returns text language sql immutable set search_path = public as $$
  select replace(to_char(n, 'FM999990.00'), '.', ',') || ' €' $$;
create or replace function public.dmy(d date) returns text language sql immutable set search_path = public as $$
  select coalesce(to_char(d, 'DD/MM/YYYY'), '—') $$;
create or replace function public.dmyh(t timestamptz) returns text language sql stable set search_path = public as $$
  select to_char(t at time zone 'Europe/Madrid', 'DD/MM/YYYY HH24:MI') $$;

create or replace function public.audit_payments()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_client text;
begin
  if tg_op = 'INSERT' then
    perform audit('pagos', 'Registró un pago',
      eur(new.amount) || ' · ' || new.method || ' · pagado hasta ' || dmy(new.period_to)
        || case when new.sessions > 0 then ' · ' || new.sessions || ' sesiones' else '' end, client_name(new.user_id));
    return null;
  end if;
  v_client := coalesce(nullif(client_name(old.user_id), ''), to_jsonb(old)->>'client_name', '');
  if tg_op = 'DELETE' then
    perform audit('pagos', 'Borró un pago', eur(old.amount) || ' · ' || old.method || ' · del ' || dmy(old.paid_on), v_client);
  elsif (old.amount, old.method, old.paid_on, old.period_to) is distinct from (new.amount, new.method, new.paid_on, new.period_to) then
    perform audit('pagos', 'Cambió un pago',
      eur(old.amount) || ' · ' || old.method || ' · ' || dmy(old.paid_on) || ' → ' || eur(new.amount) || ' · ' || new.method || ' · ' || dmy(new.paid_on), v_client);
  end if;
  return null;
end $$;
drop trigger if exists audit_payments on public.payments;
create trigger audit_payments after insert or update or delete on public.payments
  for each row execute function public.audit_payments();

create or replace function public.audit_packs()
returns trigger language plpgsql security definer set search_path = public as $$
declare d int;
begin
  if tg_op = 'INSERT' then
    if via_rpc('record_payment') then return null; end if; -- ya sale en el pago
    perform audit('sesiones', 'Añadió sesiones', '+' || new.amount || ' · del ' || dmy(new.starts_on) || ' al ' || dmy(new.expires_on), client_name(new.user_id));
  elsif tg_op = 'UPDATE' then
    if via_rpc('validate_qr', 'door_sync') then return null; end if; -- entrada por la puerta
    d := new.remaining - old.remaining;
    if d <> 0 then
      perform audit('sesiones', case when d < 0 then 'Quitó sesiones' else 'Devolvió sesiones' end,
        case when d > 0 then '+' else '' end || d || ' · quedan ' || new.remaining || ' de ' || new.amount, client_name(new.user_id));
    end if;
    if (old.amount, old.starts_on, old.expires_on) is distinct from (new.amount, new.starts_on, new.expires_on) then
      perform audit('sesiones', 'Cambió un bono', old.amount || ' sesiones hasta ' || dmy(old.expires_on) || ' → ' || new.amount || ' hasta ' || dmy(new.expires_on), client_name(new.user_id));
    end if;
  elsif exists (select 1 from profiles where id = old.user_id) then -- si no existe, se está borrando el cliente entero
    perform audit('sesiones', 'Borró un bono', 'quedaban ' || old.remaining || ' de ' || old.amount || ' · hasta ' || dmy(old.expires_on), client_name(old.user_id));
  end if;
  return null;
end $$;
drop trigger if exists audit_packs on public.session_packs;
create trigger audit_packs after insert or update or delete on public.session_packs
  for each row execute function public.audit_packs();

create or replace function public.audit_entries()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from profiles where id = old.user_id) then
    perform audit('sesiones', 'Borró una entrada', dmyh(old.created_at) || ' · ' || old.door, client_name(old.user_id));
  end if;
  return null;
end $$;
drop trigger if exists audit_entries on public.entries;
create trigger audit_entries after delete on public.entries for each row execute function public.audit_entries();

create or replace function public.audit_bookings()
returns trigger language plpgsql security definer set search_path = public as $$
declare c classes%rowtype;
begin
  select * into c from classes where id = old.class_id;
  if found and old.user_id <> auth.uid() and exists (select 1 from profiles where id = old.user_id) then
    perform audit('clases', 'Quitó una reserva', c.title || ' · ' || dmyh(c.starts_at), client_name(old.user_id));
  end if;
  return null;
end $$;
drop trigger if exists audit_bookings on public.bookings;
create trigger audit_bookings after delete on public.bookings for each row execute function public.audit_bookings();

-- Clases: crear o borrar varias de una vez sale como una sola operación por nombre
create or replace function public.audit_classes_many()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select title, count(*) n, min(starts_at) a, max(starts_at) b from changed group by title loop
    perform audit('clases', case when tg_op = 'INSERT' then 'Creó ' else 'Borró ' end || case when r.n = 1 then 'una clase' else r.n || ' clases' end,
      r.title || ' · ' || dmyh(r.a) || case when r.n > 1 then ' → ' || dmyh(r.b) else '' end);
  end loop;
  return null;
end $$;
drop trigger if exists audit_classes_ins on public.classes;
create trigger audit_classes_ins after insert on public.classes
  referencing new table as changed for each statement execute function public.audit_classes_many();
drop trigger if exists audit_classes_del on public.classes;
create trigger audit_classes_del after delete on public.classes
  referencing old table as changed for each statement execute function public.audit_classes_many();

create or replace function public.audit_classes_upd()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform audit('clases', 'Cambió una clase', concat_ws(' · ', old.title || ' ' || dmyh(old.starts_at),
    case when old.title <> new.title then 'nombre → ' || new.title end,
    case when old.starts_at <> new.starts_at then 'fecha → ' || dmyh(new.starts_at) end,
    case when old.capacity <> new.capacity then 'plazas ' || old.capacity || ' → ' || new.capacity end,
    case when old.duration_min <> new.duration_min then 'duración ' || old.duration_min || ' → ' || new.duration_min || ' min' end,
    case when old.coach <> new.coach then 'monitor → ' || coalesce(nullif(new.coach, ''), 'ninguno') end,
    case when old.description <> new.description then 'descripción cambiada' end));
  return null;
end $$;
drop trigger if exists audit_classes_upd on public.classes;
create trigger audit_classes_upd after update on public.classes
  for each row when (old.* is distinct from new.*) execute function public.audit_classes_upd();

create or replace function public.audit_notices()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  -- Los avisos automáticos y los que caen al borrar un cliente no cuentan
  for r in select title, count(*) n, bool_or(user_id is null) todos, min(user_id::text)::uuid uno from changed c
           where auto_key is null and (tg_op = 'INSERT' or user_id is null or exists (select 1 from profiles p where p.id = c.user_id))
           group by title loop
    perform audit('avisos', case when tg_op = 'INSERT' then 'Envió un aviso' else 'Borró un aviso' end,
      r.title || case when r.todos then ' · para todos' when r.n > 1 then ' · a ' || r.n || ' clientes' else '' end,
      case when not r.todos and r.n = 1 then client_name(r.uno) else '' end);
  end loop;
  return null;
end $$;
drop trigger if exists audit_notices_ins on public.notifications;
create trigger audit_notices_ins after insert on public.notifications
  referencing new table as changed for each statement execute function public.audit_notices();
drop trigger if exists audit_notices_del on public.notifications;
create trigger audit_notices_del after delete on public.notifications
  referencing old table as changed for each statement execute function public.audit_notices();

create or replace function public.audit_profiles()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_detail text;
begin
  if tg_op = 'INSERT' and auth.uid() <> new.id then
    perform audit('clientes', 'Dio de alta a un cliente', coalesce(nullif(new.email, ''), 'sin correo') || ' · ' || new.phone, trim(new.first_name || ' ' || new.last_name));
  elsif tg_op = 'INSERT' then
    -- Alta de un cliente: un fallo aquí nunca debe impedir el registro
    begin
      insert into audit_log (actor, actor_name, actor_role, kind, action, client_name)
      values (new.id, trim(new.first_name || ' ' || new.last_name), 'cliente', 'clientes', 'Se registró en la app', trim(new.first_name || ' ' || new.last_name));
    exception when others then raise warning 'audit: %', sqlerrm; end;
  elsif tg_op = 'DELETE' then
    if auth.uid() = old.id then
      insert into audit_log (actor, actor_name, actor_role, kind, action, client_name)
      values (old.id, trim(old.first_name || ' ' || old.last_name), 'cliente', 'clientes', 'Borró su cuenta', trim(old.first_name || ' ' || old.last_name));
    else
      perform audit('clientes', 'Borró un cliente', old.email, trim(old.first_name || ' ' || old.last_name));
    end if;
  elsif not via_rpc('record_payment') then -- el pago ya dice hasta cuándo queda pagado
    v_detail := concat_ws(' · ',
      case when old.activity <> new.activity then 'actividad: ' || coalesce(nullif(old.activity, ''), '—') || ' → ' || coalesce(nullif(new.activity, ''), '—') end,
      case when old.fee <> new.fee then 'cuota: ' || eur(old.fee) || ' → ' || eur(new.fee) end,
      case when old.next_payment is distinct from new.next_payment then 'próximo pago: ' || dmy(old.next_payment) || ' → ' || dmy(new.next_payment) end,
      case when old.notes <> new.notes then 'notas: ' || coalesce(nullif(new.notes, ''), 'vacías') end,
      case when (old.first_name, old.last_name) <> (new.first_name, new.last_name) then 'nombre: ' || old.first_name || ' ' || old.last_name || ' → ' || new.first_name || ' ' || new.last_name end,
      case when old.phone <> new.phone then 'teléfono: ' || old.phone || ' → ' || new.phone end,
      case when old.email <> new.email then 'correo: ' || old.email || ' → ' || new.email end,
      case when old.is_admin <> new.is_admin then case when new.is_admin then 'ahora es jefe' else 'ya no es jefe' end end);
    if v_detail <> '' then perform audit('clientes', 'Cambió la ficha', v_detail, client_name(new.id)); end if;
  end if;
  return null;
end $$;
drop trigger if exists audit_profiles on public.profiles;
create trigger audit_profiles after insert or update or delete on public.profiles
  for each row execute function public.audit_profiles();

create or replace function public.audit_settings()
returns trigger language plpgsql security definer set search_path = public as $$
declare v jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
begin
  if tg_table_name = 'pages' then
    perform audit('ajustes', 'Cambió el contenido', case v->>'slug' when 'nutricion' then 'Nutrición' when 'entreno' then 'Entreno Personal' else v->>'slug' end);
  else
    perform audit('ajustes', case tg_op when 'INSERT' then 'Creó un lector de puerta' when 'DELETE' then 'Borró un lector de puerta' else 'Cambió un lector de puerta' end, v->>'name');
  end if;
  return null;
end $$;
drop trigger if exists audit_pages on public.pages;
create trigger audit_pages after insert or update or delete on public.pages for each row execute function public.audit_settings();
drop trigger if exists audit_doors on public.door_keys;
create trigger audit_doors after insert or update or delete on public.door_keys for each row execute function public.audit_settings();

-- Hora de cada inicio de sesión (jefe y puestos). Un fallo aquí nunca debe impedir entrar.
create or replace function public.audit_login()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (actor, actor_name, actor_role, kind, action)
  select id, name, 'puesto', 'acceso', 'Inició sesión' from staff where id = new.id and (active or not own_login)
  union all
  select id, trim(first_name || ' ' || last_name), 'jefe', 'acceso', 'Inició sesión' from profiles where id = new.id and is_admin;
  return null;
exception when others then
  raise warning 'audit_login: %', sqlerrm;
  return null;
end $$;
drop trigger if exists on_auth_login on auth.users;
create trigger on_auth_login after update of last_sign_in_at on auth.users
  for each row when (old.last_sign_in_at is distinct from new.last_sign_in_at) execute function public.audit_login();

-- ---------- Solo el jefe puede cambiar la contraseña de un puesto con login creado por él ----------
-- Las funciones del jefe marcan 'gymreto.jefe' dentro de su transacción; cualquier otro camino se rechaza.
create or replace function public.protect_staff_login()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('gymreto.jefe', true), '') <> '1' and exists (select 1 from staff where id = new.id and not own_login) then
    raise exception 'Solo el jefe puede cambiar los datos de acceso de un puesto';
  end if;
  return new;
end $$;
drop trigger if exists on_auth_staff_guard on auth.users;
create trigger on_auth_staff_guard before update on auth.users
  for each row when (old.encrypted_password is distinct from new.encrypted_password
    or old.email is distinct from new.email or coalesce(old.email_change, '') <> coalesce(new.email_change, '')
    or coalesce(old.phone, '') <> coalesce(new.phone, '') or coalesce(old.phone_change, '') <> coalesce(new.phone_change, ''))
  execute function public.protect_staff_login();

create or replace function public.check_staff_pass(p_pass text)
returns void language plpgsql immutable set search_path = public as $$
begin
  if length(coalesce(p_pass, '')) < 8 or octet_length(p_pass) > 72 then raise exception 'contrasena_corta'; end if;
end $$;

create or replace function public.staff_create(p_name text, p_login text, p_pass text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid := gen_random_uuid(); v_email text := p_login || '@puesto.invalid'; v_name text := trim(coalesce(p_name, ''));
begin
  if not is_admin() then raise exception 'solo_admin'; end if;
  if v_name = '' or coalesce(p_login, '') !~ '^[a-z0-9]+(\.[a-z0-9]+)*$' or length(p_login) > 60 then raise exception 'nombre_no_valido'; end if;
  perform check_staff_pass(p_pass);
  if exists (select 1 from staff where login = p_login and deleted_at is null) or exists (select 1 from auth.users where email = v_email) then
    raise exception 'ya_existe';
  end if;
  insert into staff (id, name, login) values (v_id, v_name, p_login);
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email, crypt(p_pass, gen_salt('bf', 10)), now(),
    '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false), 'email', now(), now(), now());
  perform audit('puestos', 'Creó un puesto', v_name);
  return v_id;
end $$;

create or replace function public.staff_set_password(p_id uuid, p_pass text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not is_admin() then raise exception 'solo_admin'; end if;
  perform check_staff_pass(p_pass);
  if not exists (select 1 from staff where id = p_id and deleted_at is null and not own_login) then raise exception 'no_existe'; end if;
  perform set_config('gymreto.jefe', '1', true);
  update auth.users set encrypted_password = crypt(p_pass, gen_salt('bf', 10)), updated_at = now() where id = p_id;
  perform set_config('gymreto.jefe', '', true);
  delete from auth.sessions where user_id = p_id; -- tiene que volver a entrar con la nueva
  perform audit('puestos', 'Cambió la contraseña', (select name from staff where id = p_id));
end $$;

create or replace function public.staff_set_active(p_id uuid, p_active boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'solo_admin'; end if;
  update staff set active = p_active where id = p_id and deleted_at is null;
  if not found then raise exception 'no_existe'; end if;
  -- Si es un cliente con puesto, solo pierde el panel: su cuenta de cliente sigue igual
  if not (select own_login from staff where id = p_id) then
    update auth.users set banned_until = case when p_active then null else now() + interval '100 years' end where id = p_id;
    if not p_active then delete from auth.sessions where user_id = p_id; end if;
  end if;
  perform audit('puestos', case when p_active then 'Desbloqueó un puesto' else 'Bloqueó un puesto' end, (select name from staff where id = p_id));
end $$;

-- Quita el puesto; lo que hizo se conserva en Vigilancia. Si es un cliente, conserva su cuenta de cliente
create or replace function public.staff_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'solo_admin'; end if;
  update staff set active = false, deleted_at = now() where id = p_id and deleted_at is null;
  if not found then raise exception 'no_existe'; end if;
  delete from auth.users u using staff s where u.id = p_id and s.id = u.id and not s.own_login;
  perform audit('puestos', 'Eliminó un puesto', (select name from staff where id = p_id));
end $$;

-- El jefe ofrece un puesto a un cliente ya registrado (o le cambia el nombre del puesto)
create or replace function public.staff_offer(p_user uuid, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare v_name text := trim(coalesce(p_name, ''));
begin
  if not is_admin() then raise exception 'solo_admin'; end if;
  if v_name = '' or length(v_name) > 60 then raise exception 'nombre_no_valido'; end if;
  if not exists (select 1 from profiles where id = p_user and not is_admin) then raise exception 'no_existe'; end if;
  insert into staff (id, name, login, own_login) select id, v_name, email, true from profiles where id = p_user
  on conflict (id) do update set name = excluded.name, login = excluded.login, active = true, deleted_at = null;
  perform audit('puestos', 'Dio un puesto', v_name, client_name(p_user));
end $$;
revoke all on function public.staff_offer(uuid, text) from public, anon;
grant execute on function public.staff_offer(uuid, text) to authenticated;

-- Si se borra la cuenta del cliente, su puesto se cierra
create or replace function public.staff_profile_gone()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update staff set active = false, deleted_at = now() where id = old.id and deleted_at is null;
  return null;
end $$;
revoke all on function public.staff_profile_gone() from public, anon, authenticated;
drop trigger if exists staff_profile_gone on public.profiles;
create trigger staff_profile_gone after delete on public.profiles
  for each row execute function public.staff_profile_gone();

create or replace function public.staff_list()
returns table (id uuid, name text, login text, active boolean, deleted boolean, created_at timestamptz,
  last_login timestamptz, last_action timestamptz, ops_today int)
language sql stable security definer set search_path = public as $$
  select s.id, s.name, s.login, s.active, s.deleted_at is not null, s.created_at,
    (select max(a.at) from audit_log a where a.actor = s.id and a.action = 'Inició sesión'),
    (select max(a.at) from audit_log a where a.actor = s.id),
    (select count(*)::int from audit_log a where a.actor = s.id and a.kind <> 'acceso'
       and a.at >= today_es()::timestamp at time zone 'Europe/Madrid')
  from staff s where is_admin() order by s.deleted_at is not null, s.name;
$$;

-- Quién está usando el panel. Si vuelve después de 30 minutos sin hacer nada, se apunta que lo abrió.
create or replace function public.panel_me()
returns json language plpgsql security definer set search_path = public as $$
declare v json;
begin
  if is_admin() then select json_build_object('role', 'jefe', 'name', trim(first_name || ' ' || last_name)) into v from profiles where id = auth.uid();
  elsif is_staff() then select json_build_object('role', 'puesto', 'name', name) into v from staff where id = auth.uid();
  elsif exists (select 1 from staff where id = auth.uid() and not own_login) then return json_build_object('role', 'bloqueado');
  else return json_build_object('role', null); end if;
  if not exists (select 1 from audit_log where actor = auth.uid() and at > now() - interval '30 minutes') then
    perform audit('acceso', 'Abrió el panel');
  end if;
  return v;
end $$;

create or replace function public.panel_logout()
returns void language plpgsql security definer set search_path = public as $$
begin perform audit('acceso', 'Cerró sesión'); end $$;

revoke all on function public.audit(text, text, text, text), public.client_name(uuid), public.check_staff_pass(text),
  public.audit_payments(), public.audit_packs(), public.audit_entries(), public.audit_bookings(), public.audit_classes_many(),
  public.audit_classes_upd(), public.audit_notices(), public.audit_profiles(), public.audit_settings(), public.audit_login(),
  public.protect_staff_login() from public, anon, authenticated;
revoke all on function public.update_member(uuid, text, numeric, text), public.class_attendees(bigint),
  public.staff_create(text, text, text), public.staff_set_password(uuid, text), public.staff_set_active(uuid, boolean),
  public.staff_delete(uuid), public.staff_list(), public.panel_me(), public.panel_logout() from public, anon;
grant execute on function public.update_member(uuid, text, numeric, text), public.class_attendees(bigint),
  public.staff_create(text, text, text), public.staff_set_password(uuid, text), public.staff_set_active(uuid, boolean),
  public.staff_delete(uuid), public.staff_list(), public.panel_me(), public.panel_logout() to authenticated;
grant execute on function public.is_staff(), public.can_manage() to anon, authenticated;

-- =====================================================================
-- PAR-Q: cuestionario de salud antes de entrenar
-- =====================================================================
-- Son datos de salud: solo los ven el propio cliente y el jefe (los puestos no).
-- Cada envío es una fila nueva; vale el último, durante 12 meses. Se borran con la cuenta del cliente.
create table if not exists public.parq (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  answers    jsonb not null,                -- {"q1": true, … "q7": false}; true = sí
  any_yes    boolean not null,
  detail     text not null default '',
  signed_by  text not null,                 -- nombre de quien firma
  guardian   text not null default '',      -- madre, padre o tutor si es menor
  consent    boolean not null check (consent),
  created_at timestamptz not null default now()
);
create index if not exists parq_user on public.parq (user_id, created_at desc);
alter table public.parq enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'parq' and policyname = 'parq propio o jefe') then
    create policy "parq propio o jefe" on public.parq for select to authenticated
      using (user_id = (select auth.uid()) or (select public.is_admin()));
  end if;
end $$;
-- Desde la app solo se puede leer; se guarda con submit_parq y nadie cambia lo que firmó el cliente
revoke all on public.parq from anon, authenticated;
grant select on public.parq to authenticated;

create or replace function public.submit_parq(p_answers jsonb, p_detail text, p_signed_by text, p_guardian text, p_consent boolean)
returns json language plpgsql security definer set search_path = public as $$
declare v_answers jsonb := '{}'; v_yes boolean := false; k text;
begin
  if not exists (select 1 from profiles where id = auth.uid()) then raise exception 'no_autorizado'; end if;
  if p_consent is not true then raise exception 'falta_consentimiento'; end if;
  if trim(coalesce(p_signed_by, '')) = '' then raise exception 'falta_firma'; end if;
  foreach k in array array['q1','q2','q3','q4','q5','q6','q7'] loop
    if jsonb_typeof(p_answers->k) is distinct from 'boolean' then raise exception 'faltan_respuestas'; end if;
    v_answers := v_answers || jsonb_build_object(k, p_answers->k);
    v_yes := v_yes or (p_answers->>k)::boolean;
  end loop;
  insert into parq (user_id, answers, any_yes, detail, signed_by, guardian, consent)
  values (auth.uid(), v_answers, v_yes, left(trim(coalesce(p_detail, '')), 1000), left(trim(p_signed_by), 120), left(trim(coalesce(p_guardian, '')), 120), true);
  return json_build_object('ok', true, 'any_yes', v_yes);
end $$;
revoke all on function public.submit_parq(jsonb, text, text, text, boolean) from public, anon;
grant execute on function public.submit_parq(jsonb, text, text, text, boolean) to authenticated;

-- =====================================================================
-- Gestión: gastos y factura global de las ventas en efectivo (solo el jefe)
-- =====================================================================

-- Si un pago llega sin método, no se da por hecho que fue en efectivo
alter table public.payments alter column method set default 'sin indicar';

create table if not exists public.expenses (
  id          bigint generated always as identity primary key,
  spent_on    date not null,
  concept     text not null check (trim(concept) <> ''),
  category    text not null default 'Otros',
  supplier    text not null default '',        -- proveedor o nº de factura
  method      text not null default 'sin indicar',
  amount      numeric(10,2) not null check (amount > 0),
  created_at  timestamptz not null default now()
);
create index if not exists expenses_spent_on on public.expenses (spent_on);
alter table public.expenses enable row level security;
drop policy if exists "jefe gestiona gastos" on public.expenses;
create policy "jefe gestiona gastos" on public.expenses
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
revoke all on public.expenses from anon, authenticated;
grant select, insert, delete on public.expenses to authenticated;

-- Datos fiscales del gimnasio (una sola fila; los rellena el jefe en el panel)
create table if not exists public.fiscal_settings (
  id        boolean primary key default true check (id),
  name      text not null default '',
  nif       text not null default '',
  address   text not null default '',
  zip       text not null default '',
  city      text not null default '',
  province  text not null default '',
  phone     text not null default '',
  email     text not null default '',
  customer  text not null default 'Clientes varios (ventas en efectivo)',
  concept   text not null default 'Servicios de gimnasio cobrados en efectivo',
  note      text not null default '',
  series    text not null default 'EF' check (series ~ '^[A-Z0-9]{1,10}$'),
  vat_rate  numeric(4,2) not null default 21 check (vat_rate >= 0 and vat_rate < 100)
);
insert into public.fiscal_settings (id) values (true) on conflict do nothing;
alter table public.fiscal_settings enable row level security;
drop policy if exists "jefe ve datos fiscales" on public.fiscal_settings;
create policy "jefe ve datos fiscales" on public.fiscal_settings
  for select to authenticated using ((select public.is_admin()));
drop policy if exists "jefe cambia datos fiscales" on public.fiscal_settings;
create policy "jefe cambia datos fiscales" on public.fiscal_settings
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
revoke all on public.fiscal_settings from anon, authenticated;
grant select, update on public.fiscal_settings to authenticated;

-- Facturas globales: guardan una copia de los datos fiscales y del detalle por día con los que se hicieron
create table if not exists public.global_invoices (
  id           bigint generated always as identity primary key,
  series       text not null,
  year         int  not null,
  number       int  not null,
  issued_on    date not null,
  period_from  date not null,
  period_to    date not null,
  n_payments   int  not null,
  total        numeric(12,2) not null,
  base         numeric(12,2) not null,
  vat          numeric(12,2) not null,
  vat_rate     numeric(4,2) not null,
  fiscal       jsonb not null,
  days         jsonb not null,                 -- [{d, n, total}]
  created_at   timestamptz not null default now(),
  unique (series, year, number)
);
alter table public.global_invoices enable row level security;
drop policy if exists "jefe ve facturas globales" on public.global_invoices;
create policy "jefe ve facturas globales" on public.global_invoices
  for select to authenticated using ((select public.is_admin()));
revoke all on public.global_invoices from anon, authenticated;
grant select on public.global_invoices to authenticated; -- se crean y se anulan solo con las funciones de abajo

-- Cada pago entra como mucho en una factura
alter table public.payments add column if not exists invoice_id bigint references public.global_invoices on delete set null;
create index if not exists payments_invoice on public.payments (invoice_id) where invoice_id is not null;

create or replace function public.invoice_label(i public.global_invoices)
returns text language sql immutable set search_path = public as $$
  select i.series || '-' || i.year || '-' || lpad(i.number::text, 4, '0') $$;

-- Un pago ya facturado no se puede borrar ni cambiar (la factura dejaría de cuadrar)
create or replace function public.protect_invoiced_payment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.invoice_id is null then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op = 'DELETE' or (old.amount, old.method, old.paid_on) is distinct from (new.amount, new.method, new.paid_on) then
    raise exception 'pago_facturado';
  end if;
  return new;
end $$;
drop trigger if exists protect_invoiced_payment on public.payments;
create trigger protect_invoiced_payment before update or delete on public.payments
  for each row execute function public.protect_invoiced_payment();

-- Genera la factura con los pagos en efectivo del periodo que aún no están en otra factura.
-- Los importes cobrados llevan el IVA incluido: base = total / (1 + IVA) y el resto es IVA.
create or replace function public.create_global_invoice(p_from date, p_to date, p_issued_on date)
returns public.global_invoices language plpgsql security definer set search_path = public as $$
declare f fiscal_settings%rowtype; inv global_invoices%rowtype; v_ids bigint[]; v_total numeric; v_days jsonb; v_base numeric; v_num int;
begin
  if not public.is_admin() then raise exception 'solo_admin'; end if;
  if p_from is null or p_to is null or p_issued_on is null or p_from > p_to then raise exception 'periodo_no_valido'; end if;
  perform pg_advisory_xact_lock(hashtext('global_invoices'));
  select * into f from fiscal_settings;
  if '' in (trim(f.name), trim(f.nif), trim(f.address), trim(f.zip), trim(f.city)) then raise exception 'faltan_datos_fiscales'; end if;
  if exists (select 1 from global_invoices where series = f.series and issued_on > p_issued_on) then raise exception 'fecha_anterior'; end if;

  with c as (select id, paid_on, amount from payments
             where method = 'efectivo' and amount > 0 and invoice_id is null and paid_on between p_from and p_to for update),
       g as (select paid_on, count(*) n, sum(amount) t from c group by paid_on)
  select (select array_agg(id) from c), (select sum(t) from g),
         (select jsonb_agg(jsonb_build_object('d', paid_on, 'n', n, 'total', t) order by paid_on) from g)
    into v_ids, v_total, v_days;
  if v_ids is null then raise exception 'sin_ventas'; end if;

  v_base := round(v_total / (1 + f.vat_rate / 100), 2);
  select coalesce(max(number), 0) + 1 into v_num from global_invoices
    where series = f.series and year = extract(year from p_issued_on);
  insert into global_invoices (series, year, number, issued_on, period_from, period_to, n_payments, total, base, vat, vat_rate, fiscal, days)
  values (f.series, extract(year from p_issued_on), v_num, p_issued_on, p_from, p_to, cardinality(v_ids), v_total, v_base, v_total - v_base,
          f.vat_rate, to_jsonb(f) - 'id', v_days)
  returning * into inv;
  update payments set invoice_id = inv.id where id = any (v_ids);
  perform audit('gastos', 'Generó una factura global', invoice_label(inv) || ' · ' || eur(v_total) || ' · del ' || dmy(p_from) || ' al ' || dmy(p_to));
  return inv;
end $$;

-- Solo se puede anular la última de su serie y año: así no quedan huecos en la numeración
create or replace function public.delete_last_global_invoice(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare inv global_invoices%rowtype;
begin
  if not public.is_admin() then raise exception 'solo_admin'; end if;
  perform pg_advisory_xact_lock(hashtext('global_invoices'));
  select * into inv from global_invoices where id = p_id;
  if not found then raise exception 'no_existe'; end if;
  if exists (select 1 from global_invoices where series = inv.series and year = inv.year and number > inv.number) then
    raise exception 'no_es_la_ultima';
  end if;
  delete from global_invoices where id = p_id;
  perform audit('gastos', 'Borró una factura global', invoice_label(inv) || ' · ' || eur(inv.total));
end $$;

create or replace function public.audit_expenses()
returns trigger language plpgsql security definer set search_path = public as $$
declare e expenses%rowtype;
begin
  if tg_op = 'INSERT' then e := new; else e := old; end if;
  perform audit('gastos', case when tg_op = 'INSERT' then 'Añadió un gasto' else 'Borró un gasto' end,
    e.concept || ' · ' || eur(e.amount) || ' · ' || e.method || ' · del ' || dmy(e.spent_on));
  return null;
end $$;
drop trigger if exists audit_expenses on public.expenses;
create trigger audit_expenses after insert or delete on public.expenses
  for each row execute function public.audit_expenses();

revoke all on function public.protect_invoiced_payment(), public.audit_expenses(),
  public.invoice_label(public.global_invoices) from public, anon, authenticated;
revoke all on function public.create_global_invoice(date, date, date), public.delete_last_global_invoice(bigint) from public, anon;
grant execute on function public.create_global_invoice(date, date, date), public.delete_last_global_invoice(bigint) to authenticated;

-- =====================================================================
-- Alta manual: el jefe o un puesto registra a un cliente desde el panel
-- =====================================================================
-- El cliente queda con cuenta y sin contraseña conocida: la elige él con el enlace que le llega por correo.
-- Sin correo, la cuenta lleva una dirección interna (@cliente.invalid) y su ficha queda con el correo vacío.
create or replace function public.admin_create_client(p_first text, p_last text, p_phone text, p_email text default '')
returns json language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid := gen_random_uuid(); v_first text := trim(coalesce(p_first, '')); v_last text := trim(coalesce(p_last, ''));
        v_phone text := trim(coalesce(p_phone, '')); v_mail text := lower(trim(coalesce(p_email, ''))); v_login text;
begin
  if not can_manage() then raise exception 'sin_permiso'; end if;
  if v_first = '' or v_last = '' or length(v_first) > 80 or length(v_last) > 80 then return json_build_object('ok', false, 'reason', 'nombre_no_valido'); end if;
  if v_phone = '' or length(v_phone) > 30 then return json_build_object('ok', false, 'reason', 'telefono_no_valido'); end if;
  if v_mail <> '' and not client_email_ok(v_mail) then return json_build_object('ok', false, 'reason', 'correo_no_valido'); end if;
  if v_mail <> '' and exists (select 1 from auth.users where lower(email) = v_mail) then
    return json_build_object('ok', false, 'reason', 'correo_usado', 'id', (select p.id from profiles p join auth.users u on u.id = p.id where lower(u.email) = v_mail limit 1));
  end if;
  v_login := coalesce(nullif(v_mail, ''), v_id || '@cliente.invalid');
  -- El perfil lo crea el mismo disparador que en el registro normal (handle_new_user)
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_login,
    crypt(encode(gen_random_bytes(32), 'hex'), gen_salt('bf', 10)), now(), '{"provider":"email","providers":["email"]}',
    jsonb_build_object('first_name', v_first, 'last_name', v_last, 'phone', v_phone), now(), now(), '', '', '', '');
  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', v_login, 'email_verified', true, 'phone_verified', false), 'email', null, now(), now());
  if v_mail <> '' then perform send_client_welcome(v_id); end if;
  return json_build_object('ok', true, 'id', v_id);
exception when unique_violation then
  return json_build_object('ok', false, 'reason', 'correo_usado');
end $$;

-- Añade el correo a un cliente que se dio de alta sin él (no sirve para cambiar uno que ya existe)
create or replace function public.admin_add_client_email(p_user uuid, p_email text)
returns json language plpgsql security definer set search_path = public as $$
declare v_mail text := lower(trim(coalesce(p_email, '')));
begin
  if not can_manage() then raise exception 'sin_permiso'; end if;
  if not client_email_ok(v_mail) then return json_build_object('ok', false, 'reason', 'correo_no_valido'); end if;
  if exists (select 1 from auth.users where lower(email) = v_mail) then return json_build_object('ok', false, 'reason', 'correo_usado'); end if;
  update auth.users set email = v_mail, updated_at = now() where id = p_user and email like '%@cliente.invalid';
  if not found then return json_build_object('ok', false, 'reason', 'ya_tiene_correo'); end if;
  update auth.identities set identity_data = identity_data || jsonb_build_object('email', v_mail), updated_at = now()
  where user_id = p_user and provider = 'email';
  update profiles set email = v_mail where id = p_user;
  perform send_client_welcome(p_user);
  return json_build_object('ok', true);
exception when unique_violation then
  return json_build_object('ok', false, 'reason', 'correo_usado');
end $$;

create or replace function public.client_email_ok(p_mail text)
returns boolean language sql immutable set search_path = public as $$
  select length(p_mail) <= 254 and p_mail ~ '^[^@[:space:]<>"]+@[^@[:space:]<>"]+[.][a-z0-9-]{2,}$' and p_mail !~ '[.]invalid$';
$$;

-- Correo de bienvenida. El enlace para la contraseña va en otro correo, que envía Supabase
create or replace function public.send_client_welcome(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p profiles%rowtype;
begin
  select * into p from profiles where id = p_user;
  perform send_email(p.email, trim(p.first_name || ' ' || p.last_name), '¡Bienvenido a GymReto!',
    'Hola, ' || p.first_name || ':' || E'\nEn recepción te hemos creado tu cuenta de GymReto. Con ella ves tus sesiones, reservas clases y generas el QR para entrar.' ||
    E'\n\nTe llega otro correo con un enlace para elegir tu contraseña. Si ha caducado, abre la app, escribe este correo y pulsa "He olvidado mi contraseña".');
end $$;

revoke all on function public.client_email_ok(text), public.send_client_welcome(uuid) from public, anon, authenticated;
revoke all on function public.admin_create_client(text, text, text, text), public.admin_add_client_email(uuid, text) from public, anon;
grant execute on function public.admin_create_client(text, text, text, text), public.admin_add_client_email(uuid, text) to authenticated;

-- =====================================================================
-- Notificaciones en el móvil (Web Push): llegan aunque la app esté cerrada
-- =====================================================================
-- Las envía la función "push" (supabase/functions/push). Un cliente puede tener varios dispositivos.
create table if not exists public.push_subs (
  endpoint   text primary key,
  user_id    uuid not null references public.profiles on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user on public.push_subs (user_id);
alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;
grant select, delete on public.push_subs to service_role;
grant select, insert on public.app_settings to service_role;

insert into public.app_settings (key, value) values
  ('push_url', 'https://hdjoqdqmxysazsrhrhkr.supabase.co/functions/v1/push'),
  ('push_secret', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- Envía una notificación a todos los dispositivos de un cliente
create or replace function public.send_push(p_user uuid, p_title text, p_body text, p_tag text default null)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from push_subs where user_id = p_user) then return false; end if;
  perform net.http_post(
    url := setting('push_url'),
    headers := jsonb_build_object('x-push-secret', setting('push_secret'), 'Content-Type', 'application/json'),
    body := jsonb_build_object('user_id', p_user, 'title', p_title, 'body', p_body, 'tag', p_tag),
    timeout_milliseconds := 20000);
  return true;
exception when others then
  raise notice 'No se pudo enviar la notificación: %', sqlerrm;
  return false;
end $$;
revoke all on function public.send_push(uuid, text, text, text) from public, anon, authenticated;

-- Los avisos de la cuota llegan también al móvil
create or replace function public.notify_by_push()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform send_push(new.user_id, new.title, new.body, 'cuota');
  return new;
end $$;
revoke all on function public.notify_by_push() from public, anon, authenticated;
drop trigger if exists notifications_push on public.notifications;
create trigger notifications_push after insert on public.notifications
  for each row when (new.user_id is not null and new.auto_key like 'pago%') execute function public.notify_by_push();

-- Clave pública que necesita el móvil para apuntarse
create or replace function public.push_key()
returns text language sql stable security definer set search_path = public as $$
  select setting('vapid_public');
$$;
revoke all on function public.push_key() from public, anon;
grant execute on function public.push_key() to authenticated;

-- El cliente apunta su móvil. Solo se aceptan los servicios de Google, Apple, Mozilla y Microsoft.
create or replace function public.save_push(p_endpoint text, p_p256dh text, p_auth text, p_hello boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'no_autenticado'; end if;
  if length(p_endpoint) > 1000 or p_endpoint !~ '^https://([a-z0-9-]+\.)*(fcm\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)/'
     or length(p_p256dh) not between 80 and 100 or length(p_auth) not between 16 and 40 then
    raise exception 'dispositivo_no_valido';
  end if;
  insert into push_subs (endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  -- Como mucho 5 dispositivos por persona: se quedan los últimos
  delete from push_subs where user_id = auth.uid() and endpoint not in
    (select endpoint from push_subs where user_id = auth.uid() order by (endpoint = p_endpoint) desc, created_at desc limit 5);
  if p_hello then
    perform send_push(auth.uid(), 'Avisos activados', 'Te avisaremos aquí cuando tu cuota esté a punto de vencer.', 'hola');
  end if;
end $$;
revoke all on function public.save_push(text, text, text, boolean) from public, anon;
grant execute on function public.save_push(text, text, text, boolean) to authenticated;
