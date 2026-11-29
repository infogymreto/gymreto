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
  sessions    int  not null default 8 check (sessions >= 0),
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

-- El cliente pulsa ENTRAR: genera un QR válido 20 segundos
create or replace function public.generate_qr()
returns json language plpgsql security definer set search_path = public as $$
declare
  v_sessions int;
  v_token text;
  v_exp timestamptz := now() + interval '20 seconds';
begin
  if auth.uid() is null then raise exception 'no_autenticado'; end if;
  select sessions into v_sessions from profiles where id = auth.uid();
  if coalesce(v_sessions, 0) <= 0 then
    return json_build_object('ok', false, 'reason', 'sin_sesiones');
  end if;
  -- anula QRs anteriores no usados
  delete from qr_tokens where user_id = auth.uid() and used_at is null;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into qr_tokens (token, user_id, expires_at) values (v_token, auth.uid(), v_exp);
  return json_build_object('ok', true, 'token', v_token, 'expires_at', v_exp, 'sessions', v_sessions);
end $$;
revoke all on function public.generate_qr() from public, anon;
grant execute on function public.generate_qr() to authenticated;

-- El lector de la puerta comprueba el QR: si vale, descuenta 1 sesión y registra la entrada
create or replace function public.validate_qr(p_token text, p_door_key text)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_door door_keys%rowtype;
  v_tok  qr_tokens%rowtype;
  v_prof profiles%rowtype;
begin
  select * into v_door from door_keys where key = p_door_key;
  if not found then return json_build_object('ok', false, 'reason', 'lector_no_autorizado'); end if;

  select * into v_tok from qr_tokens where token = p_token for update;
  if not found then return json_build_object('ok', false, 'reason', 'qr_no_valido'); end if;
  if v_tok.used_at is not null then return json_build_object('ok', false, 'reason', 'qr_ya_usado'); end if;
  if v_tok.expires_at < now() then return json_build_object('ok', false, 'reason', 'qr_caducado'); end if;

  select * into v_prof from profiles where id = v_tok.user_id for update;
  if v_prof.sessions <= 0 then
    return json_build_object('ok', false, 'reason', 'sin_sesiones',
      'name', v_prof.first_name || ' ' || v_prof.last_name);
  end if;

  update qr_tokens set used_at = now() where token = p_token;
  update profiles set sessions = sessions - 1 where id = v_prof.id;
  insert into entries (user_id, door) values (v_prof.id, v_door.name);
  delete from qr_tokens where expires_at < now() - interval '1 day';

  return json_build_object('ok', true,
    'name', v_prof.first_name || ' ' || v_prof.last_name,
    'remaining', v_prof.sessions - 1);
end $$;
revoke all on function public.validate_qr(text, text) from public;
grant execute on function public.validate_qr(text, text) to anon, authenticated;

-- El jefe añade (o quita, con número negativo) sesiones
create or replace function public.add_sessions(p_user uuid, p_amount int)
returns int language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if not public.is_admin() then raise exception 'solo_admin'; end if;
  update profiles set sessions = greatest(0, sessions + p_amount) where id = p_user
  returning sessions into v;
  return v;
end $$;
grant execute on function public.add_sessions(uuid, int) to authenticated;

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
declare c classes%rowtype; n int;
begin
  if auth.uid() is null then raise exception 'no_autenticado'; end if;
  select * into c from classes where id = p_class for update;
  if not found then return json_build_object('ok', false, 'reason', 'no_existe'); end if;
  if c.starts_at < now() then return json_build_object('ok', false, 'reason', 'ya_empezo'); end if;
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
grant execute on function public.generate_qr(), public.add_sessions(uuid, int), public.get_classes(timestamptz, timestamptz),
  public.book_class(bigint), public.ensure_profile(), public.is_admin() to authenticated;

-- =====================================================================
-- DESPUÉS de registrarte tú en la app, ejecuta esto con tu correo
-- para convertirte en jefe (administrador):
--
--   update public.profiles set is_admin = true where email = 'TU_CORREO';
-- =====================================================================
