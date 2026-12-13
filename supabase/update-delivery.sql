-- Afri Meals update: online orders (delivery and pickup), delivery zones,
-- 1-hour preparation time, and phone notifications for staff.
--
-- Run this AFTER schema.sql. It is safe to run more than once.
-- Supabase: SQL Editor -> New query -> paste all of this -> Run.

create extension if not exists pgcrypto;

-- ---------- Restaurant settings for online orders ----------
alter table settings add column if not exists online_enabled boolean not null default true;
alter table settings add column if not exists pickup_enabled boolean not null default true;
alter table settings add column if not exists cash_on_delivery boolean not null default false;
alter table settings add column if not exists prep_minutes int not null default 60;
alter table settings add column if not exists table_prep_minutes int not null default 30;

-- ---------- Delivery zones (price depends on how far) ----------
create table if not exists delivery_zones (
  id uuid primary key default gen_random_uuid(),
  name_en text not null,
  name_rw text not null default '',
  fee int not null default 0 check (fee >= 0),
  sort int not null default 0,
  active boolean not null default true
);
alter table delivery_zones enable row level security;
drop policy if exists "public read zones" on delivery_zones;
create policy "public read zones" on delivery_zones for select using (active);
grant select on delivery_zones to anon, authenticated;

-- Starting zones. Change the names and prices in Admin -> Delivery.
insert into delivery_zones (name_en, name_rw, fee, sort)
select * from (values
  ('Gisozi and nearby', 'Gisozi n''ahegereye', 1000, 1),
  ('Rest of Kigali', 'Ahandi muri Kigali', 2500, 2),
  ('Outside Kigali (e.g. Nyamata)', 'Hanze ya Kigali (urugero: Nyamata)', 5000, 3)
) v(a, b, c, d)
where not exists (select 1 from delivery_zones);

-- ---------- Orders: table, delivery or pickup ----------
alter table orders alter column table_no drop not null;
alter table orders add column if not exists order_type text not null default 'table';
alter table orders add column if not exists customer_name text not null default '';
alter table orders add column if not exists customer_phone text not null default '';
alter table orders add column if not exists address text not null default '';
alter table orders add column if not exists lat double precision;
alter table orders add column if not exists lng double precision;
alter table orders add column if not exists zone_name text not null default '';
alter table orders add column if not exists delivery_fee int not null default 0;
alter table orders add column if not exists ready_by timestamptz;
alter table orders add column if not exists out_at timestamptz;

alter table orders drop constraint if exists orders_status_check;
alter table orders add constraint orders_status_check check (status in
  ('awaiting_payment', 'new', 'preparing', 'ready', 'out', 'served', 'cancelled'));
alter table orders drop constraint if exists orders_type_check;
alter table orders add constraint orders_type_check check (order_type in ('table', 'delivery', 'pickup'));
alter table orders drop constraint if exists orders_table_needed;
alter table orders add constraint orders_table_needed check ((order_type = 'table') = (table_no is not null));
create index if not exists orders_phone_idx on orders (customer_phone, created_at desc);

create or replace function _order_json(p_id uuid)
returns json language sql security definer set search_path = public, extensions as $$
  select json_build_object(
    'id', o.id, 'table_no', o.table_no, 'status', o.status, 'order_type', o.order_type,
    'payment_method', o.payment_method, 'paid', o.paid, 'note', o.note,
    'total', o.total, 'delivery_fee', o.delivery_fee, 'zone_name', o.zone_name,
    'customer_name', o.customer_name, 'customer_phone', o.customer_phone,
    'address', o.address, 'lat', o.lat, 'lng', o.lng,
    'created_at', o.created_at, 'ready_by', o.ready_by, 'ready_at', o.ready_at,
    'out_at', o.out_at, 'served_at', o.served_at,
    'has_feedback', exists (select 1 from feedback f where f.order_id = o.id),
    'items', coalesce((select json_agg(json_build_object('name', i.name, 'name_rw', i.name_rw, 'qty', i.qty, 'price', i.price) order by i.id)
                       from order_items i where i.order_id = o.id), '[]'::json)
  ) from orders o where o.id = p_id
$$;
revoke all on function _order_json(uuid) from public, anon, authenticated;

-- ---------- Table orders: same as before, plus a ready-by time (30 minutes by default) ----------
create or replace function place_order(p_code text, p_items jsonb, p_note text, p_payment text)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  v_table int; v_order uuid; v_total int := 0; r record; v_count int := 0; v_prep int;
begin
  select no into v_table from dining_tables where code = p_code;
  if v_table is null then raise exception 'Unknown table. Please scan the QR code on your table again.'; end if;
  if p_payment not in ('counter', 'momo') then raise exception 'Choose how to pay'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then
    raise exception 'Your order is empty';
  end if;
  if (select count(*) from orders where table_no = v_table and created_at > now() - interval '10 minutes') >= 6 then
    raise exception 'Too many orders from this table. Please call a waiter.';
  end if;
  select table_prep_minutes into v_prep from settings where id = 1;

  insert into orders (table_no, note, payment_method, ready_by)
  values (v_table, left(coalesce(p_note, ''), 300), p_payment, now() + make_interval(mins => greatest(coalesce(v_prep, 30), 0)))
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

-- ---------- Customer: order online ----------
create or replace function place_online_order(
  p_type text, p_items jsonb, p_note text, p_payment text, p_name text, p_phone text,
  p_zone uuid, p_address text, p_lat double precision, p_lng double precision)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare
  st settings; z delivery_zones; v_order uuid; v_total int := 0; v_count int := 0; r record;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_name text := btrim(coalesce(p_name, ''));
begin
  select * into st from settings where id = 1;
  if not st.online_enabled then raise exception 'Online orders are closed right now. Please call us.'; end if;
  if p_type not in ('delivery', 'pickup') then raise exception 'Choose delivery or pickup'; end if;
  if p_type = 'pickup' and not st.pickup_enabled then raise exception 'Pickup is not available right now'; end if;
  if length(v_name) < 2 then raise exception 'Please write your name'; end if;

  -- Rwandan mobile numbers: 07xxxxxxxx or 2507xxxxxxxx.
  if v_phone ~ '^07[0-9]{8}$' then v_phone := '25' || v_phone; end if;
  if v_phone !~ '^2507[0-9]{8}$' then raise exception 'Enter a valid phone number, like 078 123 4567'; end if;

  if p_payment = 'momo' then
    if coalesce(st.momo_code, '') = '' then raise exception 'MoMo is not set up yet. Please call us.'; end if;
  elsif p_payment = 'counter' then
    if not st.cash_on_delivery then raise exception 'Please pay with MoMo'; end if;
  else raise exception 'Choose how to pay'; end if;

  if p_type = 'delivery' then
    select * into z from delivery_zones where id = p_zone and active;
    if not found then raise exception 'Choose your delivery area'; end if;
    if length(btrim(coalesce(p_address, ''))) < 3 then raise exception 'Tell us where to deliver'; end if;
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then
    raise exception 'Your order is empty';
  end if;
  -- Flood protection: 3 orders per phone in 30 minutes, 40 online orders in 10 minutes.
  if (select count(*) from orders where customer_phone = v_phone and created_at > now() - interval '30 minutes') >= 3 then
    raise exception 'You have just ordered. Please call us if you need to change something.';
  end if;
  if (select count(*) from orders where order_type <> 'table' and created_at > now() - interval '10 minutes') >= 40 then
    raise exception 'We are very busy. Please try again in a few minutes.';
  end if;

  insert into orders (order_type, table_no, note, payment_method, status, customer_name, customer_phone,
                      address, lat, lng, zone_name, delivery_fee, ready_by)
  values (p_type, null, left(coalesce(p_note, ''), 300), p_payment,
          case when p_payment = 'momo' then 'awaiting_payment' else 'new' end,
          left(v_name, 60), v_phone,
          case when p_type = 'delivery' then left(btrim(p_address), 300) else '' end,
          case when p_type = 'delivery' and p_lat between -90 and 90 then p_lat end,
          case when p_type = 'delivery' and p_lng between -180 and 180 then p_lng end,
          case when p_type = 'delivery' then z.name_en else '' end,
          case when p_type = 'delivery' then z.fee else 0 end,
          now() + make_interval(mins => greatest(st.prep_minutes, 0)))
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
  update orders set total = v_total + delivery_fee where id = v_order;
  return v_order;
end $$;

-- ---------- Staff: payment, delivery steps ----------
-- Waiter or admin confirms the MoMo payment arrived; the order then goes to the kitchen
-- and the 1-hour clock starts.
create or replace function confirm_payment(p_token uuid, p_order uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v_prep int;
begin
  s := _staff(p_token, array['waiter']);
  select prep_minutes into v_prep from settings where id = 1;
  update orders set status = 'new', paid = true, ready_by = now() + make_interval(mins => greatest(v_prep, 0))
  where id = p_order and status = 'awaiting_payment';
  if not found then raise exception 'This order is no longer waiting for payment'; end if;
end $$;

create or replace function set_order_status(p_token uuid, p_order uuid, p_status text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff; cur text; typ text;
begin
  s := _staff(p_token, array['kitchen', 'waiter']);
  select status, order_type into cur, typ from orders where id = p_order for update;
  if cur is null then raise exception 'Order not found'; end if;
  if p_status not in ('new', 'preparing', 'ready', 'out', 'served', 'cancelled') then
    raise exception 'Unknown status';
  end if;
  if s.role = 'kitchen' and not (
       (cur = 'new' and p_status in ('preparing', 'cancelled')) or
       (cur = 'preparing' and p_status in ('ready', 'cancelled'))) then
    raise exception 'The kitchen cannot make that change';
  end if;
  if s.role = 'waiter' and not (
       (cur = 'ready' and p_status = 'served' and typ in ('table', 'pickup')) or
       (cur = 'ready' and p_status = 'out' and typ = 'delivery') or
       (cur = 'out' and p_status = 'served') or
       (cur = 'awaiting_payment' and p_status = 'cancelled')) then
    raise exception 'Waiters cannot make that change';
  end if;
  update orders set
    status = p_status,
    ready_at = case when p_status = 'ready' then now() else ready_at end,
    out_at = case when p_status = 'out' then now() else out_at end,
    served_at = case when p_status = 'served' then now() else served_at end
  where id = p_order;
end $$;

-- scope: 'kitchen' = new + preparing; 'waiter' = payments to check, ready, out, served unpaid;
-- 'all' = today (admin)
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
    when 'waiter' then o.status in ('awaiting_payment', 'ready', 'out')
      or (o.status = 'served' and o.served_at > now() - interval '12 hours' and not o.paid)
    else o.created_at > date_trunc('day', now() at time zone 'Africa/Kigali') at time zone 'Africa/Kigali'
  end;
  return v;
end $$;

-- ---------- Admin: delivery settings and zones ----------
create or replace function admin_save_settings(p_token uuid, p jsonb)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  if length(coalesce(p->>'hero_image', '')) > 600000 then raise exception 'Photo is too large'; end if;
  update settings set
    name = coalesce(nullif(p->>'name', ''), name),
    tagline_en = coalesce(p->>'tagline_en', tagline_en),
    tagline_rw = coalesce(p->>'tagline_rw', tagline_rw),
    address = coalesce(p->>'address', address),
    hours = coalesce(p->>'hours', hours),
    phone = coalesce(p->>'phone', phone),
    momo_code = coalesce(p->>'momo_code', momo_code),
    hero_image = coalesce(p->>'hero_image', hero_image),
    online_enabled = coalesce((p->>'online_enabled')::boolean, online_enabled),
    pickup_enabled = coalesce((p->>'pickup_enabled')::boolean, pickup_enabled),
    cash_on_delivery = coalesce((p->>'cash_on_delivery')::boolean, cash_on_delivery),
    prep_minutes = coalesce(least(greatest((p->>'prep_minutes')::int, 0), 600), prep_minutes),
    table_prep_minutes = coalesce(least(greatest((p->>'table_prep_minutes')::int, 0), 600), table_prep_minutes)
  where id = 1;
end $$;

create or replace function admin_zones(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json;
begin
  s := _staff(p_token, array['admin']);
  select coalesce(json_agg(z order by z.sort, z.fee), '[]'::json) into v from delivery_zones z;
  return v;
end $$;

create or replace function admin_save_zone(p_token uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v uuid := nullif(p->>'id', '')::uuid;
begin
  s := _staff(p_token, array['admin']);
  if coalesce(btrim(p->>'name_en'), '') = '' then raise exception 'Give the area a name'; end if;
  if coalesce((p->>'fee')::int, -1) < 0 then raise exception 'Enter the delivery price'; end if;
  if v is null then
    insert into delivery_zones (name_en, name_rw, fee, sort, active)
    values (p->>'name_en', coalesce(p->>'name_rw', ''), (p->>'fee')::int, coalesce((p->>'sort')::int, 0),
            coalesce((p->>'active')::boolean, true)) returning id into v;
  else
    update delivery_zones set name_en = p->>'name_en', name_rw = coalesce(p->>'name_rw', ''), fee = (p->>'fee')::int,
      sort = coalesce((p->>'sort')::int, 0), active = coalesce((p->>'active')::boolean, true) where id = v;
  end if;
  return v;
end $$;

create or replace function admin_delete_zone(p_token uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['admin']);
  delete from delivery_zones where id = p_id;
end $$;

create or replace function admin_feedback(p_token uuid)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare s staff; v json;
begin
  s := _staff(p_token, array['admin']);
  select coalesce(json_agg(json_build_object('rating', f.rating, 'comment', f.comment, 'created_at', f.created_at,
         'table_no', o.table_no, 'order_type', o.order_type, 'customer_name', o.customer_name, 'total', o.total)
         order by f.created_at desc), '[]'::json)
  into v from (select * from feedback order by created_at desc limit 200) f join orders o on o.id = f.order_id;
  return v;
end $$;

-- ---------- Phone notifications for staff ----------
-- Each phone that turns notifications on is saved here, with the role of the person on it.
create table if not exists push_subscriptions (
  endpoint text primary key,
  staff_id uuid not null references staff(id) on delete cascade,
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table push_subscriptions enable row level security;

-- Private values only the database and the "notify" function can see.
create table if not exists app_private (
  id int primary key default 1 check (id = 1),
  notify_url text not null default 'https://konysokmwkbhrdsqefgg.supabase.co/functions/v1/notify',
  notify_secret text not null default encode(gen_random_bytes(24), 'hex'),
  vapid_public text,
  vapid_private text
);
insert into app_private (id) values (1) on conflict do nothing;
alter table app_private enable row level security;
revoke all on push_subscriptions, app_private from anon, authenticated;
-- The "notify" function reads these with the service key.
grant select, insert, update, delete on push_subscriptions, app_private to service_role;
grant select on orders, order_items, staff to service_role;

create or replace function save_push_subscription(p_token uuid, p_sub jsonb)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['kitchen', 'waiter', 'admin']);
  if coalesce(p_sub->>'endpoint', '') !~ '^https://' or p_sub->'keys'->>'p256dh' is null or p_sub->'keys'->>'auth' is null then
    raise exception 'This phone gave an invalid notification address';
  end if;
  insert into push_subscriptions (endpoint, staff_id, sub) values (p_sub->>'endpoint', s.id, p_sub)
  on conflict (endpoint) do update set staff_id = excluded.staff_id, sub = excluded.sub, created_at = now();
end $$;

create or replace function remove_push_subscription(p_token uuid, p_endpoint text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  s := _staff(p_token, array['kitchen', 'waiter', 'admin']);
  delete from push_subscriptions where endpoint = p_endpoint;
end $$;

-- pg_net lets the database call the "notify" function when an order arrives or changes.
do $$ begin
  create extension if not exists pg_net with schema extensions;
exception when others then raise notice 'pg_net not available: %', sqlerrm;
end $$;

create or replace function _notify_order() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare p app_private;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  if new.status not in ('awaiting_payment', 'new', 'ready') then return new; end if;
  select * into p from app_private where id = 1;
  begin
    perform net.http_post(
      url := p.notify_url,
      body := jsonb_build_object('order', new.id, 'status', new.status),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', p.notify_secret)
    );
  exception when others then
    -- Never block an order because a notification could not be sent.
    raise warning 'notify failed: %', sqlerrm;
  end;
  return new;
end $$;
revoke all on function _notify_order() from public, anon, authenticated;

drop trigger if exists orders_notify on orders;
create trigger orders_notify after insert or update of status on orders
  for each row execute function _notify_order();

-- ---------- Who may call what ----------
grant execute on function place_online_order(text, jsonb, text, text, text, text, uuid, text, double precision, double precision),
  confirm_payment(uuid, uuid), admin_zones(uuid), admin_save_zone(uuid, jsonb), admin_delete_zone(uuid, uuid),
  save_push_subscription(uuid, jsonb), remove_push_subscription(uuid, text)
to anon, authenticated;
