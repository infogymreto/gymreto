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
  insert into profiles (id, first_name, last_name, phone, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'first_name', ''),
    coalesce(new.raw_user_meta_data->>'last_name', ''),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    coalesce(new.email, '')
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
  if auth.uid() is null then return; end if;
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
  if not public.is_admin() then raise exception 'solo_admin'; end if;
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
  if not public.is_admin() then raise exception 'solo_admin'; end if;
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
  where public.is_admin()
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
drop policy if exists "cancelar reserva propia" on public.bookings;
create policy "cancelar reserva propia" on public.bookings
  for delete using (auth.uid() = user_id or public.is_admin());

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

create or replace function public.daily_notices()
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0; k int;
begin
  -- Sesiones que caducan hoy (y aún quedan)
  insert into notifications (title, body, user_id, auto_key)
  select 'Tus sesiones caducan hoy',
         'Hoy es el último día para usar tus ' || sum(s.remaining) || ' sesiones. Pasa por recepción para renovar tu bono.',
         s.user_id, 'cad:' || s.user_id || ':' || today_es()
  from session_packs s
  where s.expires_on = today_es() and s.remaining > 0 and s.starts_on <= today_es()
  group by s.user_id
  on conflict (auto_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Sesiones que caducan en 3 días
  insert into notifications (title, body, user_id, auto_key)
  select 'Tus sesiones caducan pronto',
         'Te quedan ' || sum(s.remaining) || ' sesiones que caducan el ' || to_char(today_es() + 3, 'DD/MM') || '. ¡Aprovéchalas!',
         s.user_id, 'cad3:' || s.user_id || ':' || (today_es() + 3)
  from session_packs s
  where s.expires_on = today_es() + 3 and s.remaining > 0 and s.starts_on <= today_es()
  group by s.user_id
  on conflict (auto_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Cuota que vence hoy
  insert into notifications (title, body, user_id, auto_key)
  select 'Hoy vence tu cuota',
         'Tu cuota de ' || coalesce(nullif(p.activity, ''), 'GymReto') || ' vence hoy. Puedes pagarla en recepción.',
         p.id, 'pago:' || p.id || ':' || p.next_payment
  from profiles p where p.next_payment = today_es()
  on conflict (auto_key) do nothing;
  get diagnostics k = row_count; n := n + k;

  -- Cuota que vence en 3 días
  insert into notifications (title, body, user_id, auto_key)
  select 'Tu cuota vence pronto',
         'Tu cuota vence el ' || to_char(p.next_payment, 'DD/MM') || '. Recuerda pagarla en recepción.',
         p.id, 'pago3:' || p.id || ':' || p.next_payment
  from profiles p where p.next_payment = today_es() + 3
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
  select id into v_pack from session_packs
    where user_id = p_user and remaining > 0 and starts_on <= v_day and expires_on >= v_day
    order by expires_on, id limit 1 for update;
  if v_pack is null then
    return json_build_object('ok', false, 'reason', 'sin_sesiones', 'name', v_prof.first_name || ' ' || v_prof.last_name);
  end if;
  update session_packs set remaining = remaining - 1 where id = v_pack;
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
      's', available_sessions(p.id),
      'v', case when not p.is_admin and pay_status(p.next_payment) in ('vencido', 'sin_cuota') then pay_status(p.next_payment) end,
      'l', (select max(e.created_at) from entries e where e.user_id = p.id))), '[]'::json)
    from profiles p where available_sessions(p.id) > 0);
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
