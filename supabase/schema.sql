-- Afri Meals restaurant system: database setup
-- Run once in Supabase: SQL Editor -> New query -> paste all of this -> Run.
--
-- Security model: the public (customers) can only READ the menu, promotions and
-- restaurant info. Everything else (placing orders, kitchen/waiter/admin work)
-- goes through the functions below, which check a table code or a staff PIN
-- session. Staff PINs are stored hashed, never in plain text.

create extension if not exists pgcrypto;

-- ---------- Tables ----------

create table if not exists settings (
  id int primary key default 1 check (id = 1),
  name text not null default 'Afri Meals',
  tagline_en text default 'Taste of Africa',
  tagline_rw text default 'Uburyohe bwa Afurika',
  address text default '',
  hours text default '',
  phone text default '',
  momo_code text default '',
  hero_image text default ''
);
-- Afri Meals MTN MoMo Pay code (change it any time in Admin -> Restaurant).
insert into settings (id, momo_code) values (1, '2373174') on conflict do nothing;

create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  name_en text not null,
  name_rw text not null default '',
  sort int not null default 0
);

create table if not exists menu_items (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references categories(id) on delete set null,
  name_en text not null,
  name_rw text not null default '',
  desc_en text not null default '',
  desc_rw text not null default '',
  price int not null check (price >= 0),
  image text not null default '',
  available boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists promotions (
  id uuid primary key default gen_random_uuid(),
  title_en text not null,
  title_rw text not null default '',
  body_en text not null default '',
  body_rw text not null default '',
  image text not null default '',
  ends_on date,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists dining_tables (
  no int primary key check (no > 0),
  code text not null unique default encode(gen_random_bytes(6), 'hex')
);

create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  table_no int not null references dining_tables(no),
  status text not null default 'new'
    check (status in ('new', 'preparing', 'ready', 'served', 'cancelled')),
  payment_method text not null default 'counter' check (payment_method in ('counter', 'momo')),
  paid boolean not null default false,
  note text not null default '',
  total int not null default 0,
  created_at timestamptz not null default now(),
  ready_at timestamptz,
  served_at timestamptz
);
create index if not exists orders_created_idx on orders (created_at desc);
create index if not exists orders_status_idx on orders (status);

create table if not exists order_items (
  id bigint generated always as identity primary key,
  order_id uuid not null references orders(id) on delete cascade,
  menu_item_id uuid references menu_items(id) on delete set null,
  name text not null,
  name_rw text not null default '',
  price int not null,
  qty int not null check (qty between 1 and 50)
);
alter table order_items add column if not exists name_rw text not null default '';

create table if not exists feedback (
  id bigint generated always as identity primary key,
  order_id uuid not null unique references orders(id) on delete cascade,
  rating int not null check (rating between 1 and 5),
  comment text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists staff (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  role text not null check (role in ('kitchen', 'waiter', 'admin')),
  pin_hash text not null,
  active boolean not null default true
);

create table if not exists staff_sessions (
  token uuid primary key default gen_random_uuid(),
  staff_id uuid not null references staff(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '16 hours'
);

create table if not exists login_failures (
  id bigint generated always as identity primary key,
  at timestamptz not null default now()
);

-- ---------- Row Level Security ----------
-- Customers may read only public things. No direct writes for anyone.

alter table settings enable row level security;
alter table categories enable row level security;
alter table menu_items enable row level security;
alter table promotions enable row level security;
alter table dining_tables enable row level security;
alter table orders enable row level security;
alter table order_items enable row level security;
alter table feedback enable row level security;
alter table staff enable row level security;
alter table staff_sessions enable row level security;
alter table login_failures enable row level security;

drop policy if exists "public read settings" on settings;
create policy "public read settings" on settings for select using (true);
drop policy if exists "public read categories" on categories;
create policy "public read categories" on categories for select using (true);
drop policy if exists "public read menu" on menu_items;
create policy "public read menu" on menu_items for select using (true);
drop policy if exists "public read promotions" on promotions;
create policy "public read promotions" on promotions
  for select using (active and (ends_on is null or ends_on >= current_date));

-- New Supabase projects no longer open tables to the website automatically,
-- so allow reading only the four public tables. Everything else stays closed.
grant select on settings, categories, menu_items, promotions to anon, authenticated;

-- ---------- Helpers ----------

-- Returns the staff member behind a session token, or raises.
create or replace function _staff(p_token uuid, p_roles text[])
returns staff language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  select st.* into s
  from staff_sessions ss join staff st on st.id = ss.staff_id
  where ss.token = p_token and ss.expires_at > now() and st.active;
  if not found then raise exception 'Please log in again'; end if;
  if not (s.role = any(p_roles) or s.role = 'admin') then
    raise exception 'Not allowed for this role';
  end if;
  return s;
end $$;
revoke all on function _staff(uuid, text[]) from public, anon, authenticated;

create or replace function _order_json(p_id uuid)
returns json language sql security definer set search_path = public, extensions as $$
  select json_build_object(
    'id', o.id, 'table_no', o.table_no, 'status', o.status,
    'payment_method', o.payment_method, 'paid', o.paid, 'note', o.note,
    'total', o.total, 'created_at', o.created_at, 'ready_at', o.ready_at,
    'served_at', o.served_at,
    'has_feedback', exists (select 1 from feedback f where f.order_id = o.id),
    'items', coalesce((select json_agg(json_build_object('name', i.name, 'name_rw', i.name_rw, 'qty', i.qty, 'price', i.price) order by i.id)
                       from order_items i where i.order_id = o.id), '[]'::json)
  ) from orders o where o.id = p_id
$$;
revoke all on function _order_json(uuid) from public, anon, authenticated;

-- ---------- Customer functions ----------

-- Table number for a QR code (so the menu can say "Table 4").
create or replace function table_for_code(p_code text)
returns int language sql security definer set search_path = public, extensions as $$
  select no from dining_tables where code = p_code
$$;

create or replace function place_order(p_code text, p_items jsonb, p_note text, p_payment text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  v_table int; v_order uuid; v_total int := 0; r record; v_count int := 0;
begin
  select no into v_table from dining_tables where code = p_code;
  if v_table is null then raise exception 'Unknown table. Please scan the QR code on your table again.'; end if;
  if p_payment not in ('counter', 'momo') then raise exception 'Choose how to pay'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then
    raise exception 'Your order is empty';
  end if;
  -- Simple flood protection: at most 6 new orders per table in 10 minutes.
  if (select count(*) from orders where table_no = v_table and created_at > now() - interval '10 minutes') >= 6 then
    raise exception 'Too many orders from this table. Please call a waiter.';
  end if;

  insert into orders (table_no, note, payment_method)
  values (v_table, left(coalesce(p_note, ''), 300), p_payment)
  returning id into v_order;

  for r in
    select m.id, m.name_en, m.name_rw, m.price, least(greatest((x->>'qty')::int, 1), 50) as qty
    from jsonb_array_elements(p_items) x
    join menu_items m on m.id = (x->>'id')::uuid and m.available
  loop
    insert into order_items (order_id, menu_item_id, name, name_rw, price, qty)
    values (v_order, r.id, r.name_en, r.name_rw, r.price, r.qty);
    v_total := v_total + r.price * r.qty;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then raise exception 'These dishes are not available right now'; end if;
  update orders set total = v_total where id = v_order;
  return v_order;
end $$;

create or replace function get_order(p_id uuid)
returns json language sql security definer set search_path = public, extensions as $$
  select _order_json(p_id)
$$;

create or replace function submit_feedback(p_order uuid, p_rating int, p_comment text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from orders where id = p_order and status = 'served') then
    raise exception 'You can rate your meal once it has been served';
  end if;
  insert into feedback (order_id, rating, comment)
  values (p_order, p_rating, left(coalesce(p_comment, ''), 1000))
  on conflict (order_id) do nothing;
end $$;

-- ---------- Staff login ----------

create or replace function staff_login(p_pin text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v_token uuid;
begin
  -- Lock all PIN logins for a while after many wrong PINs (stops guessing).
  if (select count(*) from login_failures where at > now() - interval '10 minutes') >= 15 then
    raise exception 'Too many wrong PINs. Wait 10 minutes and try again.';
  end if;
  select * into s from staff where active and pin_hash = crypt(p_pin, pin_hash) limit 1;
  if not found then
    insert into login_failures default values;
    raise exception 'Wrong PIN';
  end if;
  delete from staff_sessions where expires_at < now();
  insert into staff_sessions (staff_id) values (s.id) returning token into v_token;
  return json_build_object('token', v_token, 'role', s.role, 'name', s.name);
end $$;

create or replace function staff_logout(p_token uuid)
returns void language sql security definer set search_path = public, extensions as $$
  delete from staff_sessions where token = p_token
$$;

-- ---------- Kitchen and waiter ----------

-- scope: 'kitchen' = new + preparing; 'waiter' = ready + served today; 'all' = today (admin)
create or replace function staff_orders(p_token uuid, p_scope text)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json;
begin
  s := _staff(p_token, case p_scope when 'kitchen' then array['kitchen']
                                    when 'waiter' then array['waiter']
                                    else array['admin'] end);
  select coalesce(json_agg(_order_json(o.id) order by o.created_at), '[]'::json) into v
  from orders o
  where case p_scope
    when 'kitchen' then o.status in ('new', 'preparing')
    when 'waiter' then o.status = 'ready'
      or (o.status = 'served' and o.served_at > now() - interval '12 hours' and not o.paid)
    else o.created_at > date_trunc('day', now() at time zone 'Africa/Kigali') at time zone 'Africa/Kigali'
  end;
  return v;
end $$;

create or replace function set_order_status(p_token uuid, p_order uuid, p_status text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff; cur text;
begin
  s := _staff(p_token, array['kitchen', 'waiter']);
  select status into cur from orders where id = p_order for update;
  if cur is null then raise exception 'Order not found'; end if;
  if s.role = 'kitchen' and not (
       (cur = 'new' and p_status in ('preparing', 'cancelled')) or
       (cur = 'preparing' and p_status in ('ready', 'cancelled'))) then
    raise exception 'The kitchen cannot make that change';
  end if;
  if s.role = 'waiter' and not (cur = 'ready' and p_status = 'served') then
    raise exception 'Waiters can only mark ready orders as served';
  end if;
  if p_status not in ('new', 'preparing', 'ready', 'served', 'cancelled') then
    raise exception 'Unknown status';
  end if;
  update orders set
    status = p_status,
    ready_at = case when p_status = 'ready' then now() else ready_at end,
    served_at = case when p_status = 'served' then now() else served_at end
  where id = p_order;
end $$;

create or replace function set_order_paid(p_token uuid, p_order uuid, p_paid boolean)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['waiter']);
  update orders set paid = p_paid where id = p_order;
end $$;

-- ---------- Admin ----------

create or replace function admin_save_settings(p_token uuid, p jsonb)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  update settings set
    name = coalesce(nullif(p->>'name', ''), name),
    tagline_en = coalesce(p->>'tagline_en', tagline_en),
    tagline_rw = coalesce(p->>'tagline_rw', tagline_rw),
    address = coalesce(p->>'address', address),
    hours = coalesce(p->>'hours', hours),
    phone = coalesce(p->>'phone', phone),
    momo_code = coalesce(p->>'momo_code', momo_code),
    hero_image = coalesce(p->>'hero_image', hero_image)
  where id = 1;
end $$;

create or replace function admin_save_category(p_token uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v uuid := nullif(p->>'id', '')::uuid;
begin
  s := _staff(p_token, array['admin']);
  if v is null then
    insert into categories (name_en, name_rw, sort)
    values (p->>'name_en', coalesce(p->>'name_rw', ''), coalesce((p->>'sort')::int, 0)) returning id into v;
  else
    update categories set name_en = p->>'name_en', name_rw = coalesce(p->>'name_rw', ''),
      sort = coalesce((p->>'sort')::int, 0) where id = v;
  end if;
  return v;
end $$;

create or replace function admin_delete_category(p_token uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  delete from categories where id = p_id;
end $$;

create or replace function admin_save_item(p_token uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v uuid := nullif(p->>'id', '')::uuid;
begin
  s := _staff(p_token, array['admin']);
  if length(coalesce(p->>'image', '')) > 400000 then raise exception 'Photo is too large'; end if;
  if v is null then
    insert into menu_items (category_id, name_en, name_rw, desc_en, desc_rw, price, image, available, sort)
    values (nullif(p->>'category_id', '')::uuid, p->>'name_en', coalesce(p->>'name_rw', ''),
            coalesce(p->>'desc_en', ''), coalesce(p->>'desc_rw', ''), (p->>'price')::int,
            coalesce(p->>'image', ''), coalesce((p->>'available')::boolean, true), coalesce((p->>'sort')::int, 0))
    returning id into v;
  else
    update menu_items set category_id = nullif(p->>'category_id', '')::uuid, name_en = p->>'name_en',
      name_rw = coalesce(p->>'name_rw', ''), desc_en = coalesce(p->>'desc_en', ''),
      desc_rw = coalesce(p->>'desc_rw', ''), price = (p->>'price')::int, image = coalesce(p->>'image', ''),
      available = coalesce((p->>'available')::boolean, true), sort = coalesce((p->>'sort')::int, 0)
    where id = v;
  end if;
  return v;
end $$;

create or replace function admin_delete_item(p_token uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  delete from menu_items where id = p_id;
end $$;

create or replace function admin_promotions(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json;
begin
  s := _staff(p_token, array['admin']);
  select coalesce(json_agg(p order by p.created_at desc), '[]'::json) into v from promotions p;
  return v;
end $$;

create or replace function admin_save_promotion(p_token uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v uuid := nullif(p->>'id', '')::uuid;
begin
  s := _staff(p_token, array['admin']);
  if length(coalesce(p->>'image', '')) > 400000 then raise exception 'Photo is too large'; end if;
  if v is null then
    insert into promotions (title_en, title_rw, body_en, body_rw, image, ends_on, active)
    values (p->>'title_en', coalesce(p->>'title_rw', ''), coalesce(p->>'body_en', ''), coalesce(p->>'body_rw', ''),
            coalesce(p->>'image', ''), nullif(p->>'ends_on', '')::date, coalesce((p->>'active')::boolean, true))
    returning id into v;
  else
    update promotions set title_en = p->>'title_en', title_rw = coalesce(p->>'title_rw', ''),
      body_en = coalesce(p->>'body_en', ''), body_rw = coalesce(p->>'body_rw', ''),
      image = coalesce(p->>'image', ''), ends_on = nullif(p->>'ends_on', '')::date,
      active = coalesce((p->>'active')::boolean, true)
    where id = v;
  end if;
  return v;
end $$;

create or replace function admin_delete_promotion(p_token uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  delete from promotions where id = p_id;
end $$;

create or replace function admin_tables(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json;
begin
  s := _staff(p_token, array['admin']);
  select coalesce(json_agg(json_build_object('no', no, 'code', code) order by no), '[]'::json) into v from dining_tables;
  return v;
end $$;

-- Make sure tables 1..p_count exist (never deletes tables that have orders).
create or replace function admin_set_table_count(p_token uuid, p_count int)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  if p_count < 1 or p_count > 200 then raise exception 'Choose between 1 and 200 tables'; end if;
  insert into dining_tables (no) select g from generate_series(1, p_count) g on conflict do nothing;
  delete from dining_tables t where t.no > p_count and not exists (select 1 from orders o where o.table_no = t.no);
end $$;

-- New QR code for one table (old printed code stops working).
create or replace function admin_new_table_code(p_token uuid, p_no int)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  update dining_tables set code = encode(gen_random_bytes(6), 'hex') where no = p_no;
end $$;

create or replace function admin_staff(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json;
begin
  s := _staff(p_token, array['admin']);
  select coalesce(json_agg(json_build_object('id', id, 'name', name, 'role', role, 'active', active) order by role, name), '[]'::json)
  into v from staff;
  return v;
end $$;

create or replace function admin_save_staff(p_token uuid, p jsonb)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v uuid := nullif(p->>'id', '')::uuid; v_pin text := coalesce(p->>'pin', '');
begin
  s := _staff(p_token, array['admin']);
  if v_pin <> '' and v_pin !~ '^[0-9]{6}$' then raise exception 'PIN must be 6 digits'; end if;
  if v_pin <> '' and exists (select 1 from staff where active and pin_hash = crypt(v_pin, pin_hash) and id is distinct from v) then
    raise exception 'Someone already uses that PIN. Choose another.';
  end if;
  if v is null then
    if v_pin = '' then raise exception 'Give the new staff member a 6-digit PIN'; end if;
    insert into staff (name, role, pin_hash) values (p->>'name', p->>'role', crypt(v_pin, gen_salt('bf')));
  else
    if v = s.id and (coalesce((p->>'active')::boolean, true) = false or p->>'role' <> 'admin') then
      raise exception 'You cannot remove your own admin access';
    end if;
    update staff set name = p->>'name', role = p->>'role', active = coalesce((p->>'active')::boolean, true),
      pin_hash = case when v_pin <> '' then crypt(v_pin, gen_salt('bf')) else pin_hash end
    where id = v;
    if not coalesce((p->>'active')::boolean, true) then delete from staff_sessions where staff_id = v; end if;
  end if;
end $$;

create or replace function admin_feedback(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json;
begin
  s := _staff(p_token, array['admin']);
  select coalesce(json_agg(json_build_object('rating', f.rating, 'comment', f.comment, 'created_at', f.created_at,
         'table_no', o.table_no, 'total', o.total) order by f.created_at desc), '[]'::json)
  into v from (select * from feedback order by created_at desc limit 200) f join orders o on o.id = f.order_id;
  return v;
end $$;

-- Totals for one day (Kigali time).
create or replace function admin_report(p_token uuid, p_day date)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json; d0 timestamptz := p_day::timestamp at time zone 'Africa/Kigali';
begin
  s := _staff(p_token, array['admin']);
  select json_build_object(
    'orders', (select count(*) from orders where created_at >= d0 and created_at < d0 + interval '1 day' and status <> 'cancelled'),
    'revenue', (select coalesce(sum(total), 0) from orders where created_at >= d0 and created_at < d0 + interval '1 day' and status <> 'cancelled'),
    'paid', (select coalesce(sum(total), 0) from orders where created_at >= d0 and created_at < d0 + interval '1 day' and paid),
    'cancelled', (select count(*) from orders where created_at >= d0 and created_at < d0 + interval '1 day' and status = 'cancelled'),
    'avg_rating', (select round(avg(f.rating)::numeric, 1) from feedback f where f.created_at >= d0 and f.created_at < d0 + interval '1 day'),
    'top', (select coalesce(json_agg(t), '[]'::json) from (
        select i.name, sum(i.qty) as qty, sum(i.qty * i.price) as value
        from order_items i join orders o on o.id = i.order_id
        where o.created_at >= d0 and o.created_at < d0 + interval '1 day' and o.status <> 'cancelled'
        group by i.name order by qty desc limit 5) t)
  ) into v;
  return v;
end $$;

-- ---------- Who may call what ----------
grant execute on function table_for_code(text), place_order(text, jsonb, text, text), get_order(uuid),
  submit_feedback(uuid, int, text), staff_login(text), staff_logout(uuid), staff_orders(uuid, text),
  set_order_status(uuid, uuid, text), set_order_paid(uuid, uuid, boolean), admin_save_settings(uuid, jsonb),
  admin_save_category(uuid, jsonb), admin_delete_category(uuid, uuid), admin_save_item(uuid, jsonb),
  admin_delete_item(uuid, uuid), admin_promotions(uuid), admin_save_promotion(uuid, jsonb),
  admin_delete_promotion(uuid, uuid), admin_tables(uuid), admin_set_table_count(uuid, int),
  admin_new_table_code(uuid, int), admin_staff(uuid), admin_save_staff(uuid, jsonb), admin_feedback(uuid),
  admin_report(uuid, date)
to anon, authenticated;

-- ---------- Starting data ----------
-- 9 tables, each with its own secret QR code.
insert into dining_tables (no) select g from generate_series(1, 9) g on conflict do nothing;

-- First admin. CHANGE THIS PIN right after your first login (Admin -> Staff).
insert into staff (name, role, pin_hash)
select 'Owner', 'admin', crypt('246810', gen_salt('bf'))
where not exists (select 1 from staff where role = 'admin');

-- Sample menu so the screens aren't empty. Edit or delete in Admin -> Menu.
do $$
declare c_main uuid; c_drink uuid; c_break uuid;
begin
  if not exists (select 1 from categories) then
    insert into categories (name_en, name_rw, sort) values ('Breakfast', 'Ifunguro rya mu gitondo', 1) returning id into c_break;
    insert into categories (name_en, name_rw, sort) values ('Main dishes', 'Amafunguro nyamukuru', 2) returning id into c_main;
    insert into categories (name_en, name_rw, sort) values ('Drinks', 'Ibinyobwa', 3) returning id into c_drink;
    insert into menu_items (category_id, name_en, name_rw, desc_en, desc_rw, price, image, sort) values
      (c_break, 'African tea with chapati', 'Icyayi n''amandazi', 'Spiced milk tea with two chapati', 'Icyayi cy''amata n''amachapati abiri', 1500, 'images/tea.svg', 1),
      (c_main, 'Beef brochettes', 'Inyama zokeje (burochette)', 'Grilled beef skewers with fries or plantain', 'Inyama zokeje n''ifiriti cyangwa ibitoki', 4000, 'images/brochette.svg', 1),
      (c_main, 'Isombe with rice', 'Isombe n''umuceri', 'Cassava leaves cooked with groundnuts', 'Isombe itetse n''ubunyobwa', 3000, 'images/isombe.svg', 2),
      (c_main, 'Grilled tilapia', 'Tilapia yokeje', 'Whole tilapia with ugali and greens', 'Ifi yose n''ubugali n''imboga', 7000, 'images/fish.svg', 3),
      (c_drink, 'Fresh passion juice', 'Umutobe wa marakuja', 'Made fresh every day', 'Ukorwa buri munsi', 1000, 'images/juice.svg', 1),
      (c_drink, 'Soda', 'Fanta / Coca', '33 cl bottle', 'Icupa rya 33 cl', 800, 'images/soda.svg', 2);
  end if;
end $$;
