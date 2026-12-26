-- Orders that finish without a phone call: a set delivery fee, a hold that
-- waits while a transfer is checked, alerts for unpaid orders, product edits
-- from the admin, and automatic payments through Midtrans.
begin;
set local lock_timeout = '3s';

alter table public.orders add column payment_reported_at timestamptz;

-- With a set delivery fee the total is final at checkout. Without one the
-- order still starts as an estimate, exactly as before.
create or replace function public.create_bca_checkout(p_customer jsonb,p_items jsonb,
  p_delivery_fee_idr int,p_expected_subtotal_idr int,p_reservation_minutes int,
  p_request uuid,p_hash bytea) returns jsonb language plpgsql security definer
  set search_path=pg_catalog,public,pg_temp as $$
declare
  result jsonb;
  delivery boolean := coalesce(p_customer->>'delivery_method','pickup')='delivery';
  final_fee boolean := delivery and coalesce(p_customer->>'delivery_fee_final','false')='true';
  estimated boolean := delivery and not final_fee;
  low_fee int; high_fee int;
begin
  if p_request is null or octet_length(p_hash) is distinct from 32
    or coalesce(p_expected_subtotal_idr,0)<=0 then raise exception 'INVALID_CHECKOUT'; end if;
  if final_fee then
    if p_delivery_fee_idr is null or p_delivery_fee_idr not between 0 and 9999999
      then raise exception 'INVALID_FEE'; end if;
  elsif p_delivery_fee_idr is distinct from 0 then raise exception 'UNCONFIRMED_FEE'; end if;
  if estimated then
    low_fee := (p_customer->>'delivery_low_idr')::int;
    high_fee := (p_customer->>'delivery_high_idr')::int;
    if low_fee is null or high_fee is null or low_fee < 0 or high_fee not between low_fee and 99999999
      then raise exception 'INVALID_ESTIMATE'; end if;
  end if;
  result := public.create_order_with_reservations(p_customer,p_items,p_delivery_fee_idr,
    p_expected_subtotal_idr,p_reservation_minutes);
  update public.orders set payment_provider='bca_transfer',payment_status='pending',
    delivery_low_idr=low_fee,delivery_high_idr=high_fee,
    delivery_review_until=case when estimated then (result->>'expires_at')::timestamptz end,
    transfer_due_at=case when not estimated then (result->>'expires_at')::timestamptz end,
    checkout_request_id=p_request
    where id=(result->>'order_id')::uuid;
  insert into public.guest_receipt_tokens(order_id,token_hash,expires_at)
    values ((result->>'order_id')::uuid,p_hash,now()+interval '30 days');
  return result;
end;
$$;
revoke all on function public.create_bca_checkout(jsonb,jsonb,int,int,int,uuid,bytea)
  from public,anon,authenticated;
grant execute on function public.create_bca_checkout(jsonb,jsonb,int,int,int,uuid,bytea) to service_role;

-- One alert per order and event. Staff who receive order emails get one each.
create or replace function public.notify_order(p_order uuid,p_event text,p_customer boolean default false)
returns void language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare notice uuid; person record; told int := 0; key text := p_event||':'||p_order::text;
begin
  if p_event not in ('order_placed','payment_reported') then raise exception 'INVALID_EVENT'; end if;
  insert into public.admin_notifications(order_id,event_key,event_type)
    values (p_order,key,p_event) on conflict (event_key) do nothing returning id into notice;
  if notice is null then return; end if;
  for person in select user_id from public.staff_members
    where active and notify_paid_orders and role in ('owner','store_admin')
  loop
    insert into public.notification_outbox(notification_id,event_key,recipient_user_id,channel)
      values (notice,key||':email:'||person.user_id::text,person.user_id,'email') on conflict (event_key) do nothing;
    told := told+1;
  end loop;
  if told=0 then
    insert into public.notification_outbox(notification_id,event_key,channel)
      values (notice,key||':email:unconfigured','email') on conflict (event_key) do nothing;
  end if;
  if p_customer then
    insert into public.notification_outbox(notification_id,event_key,recipient_kind,channel)
      values (notice,key||':email:customer','customer','email') on conflict (event_key) do nothing;
  end if;
end;
$$;
revoke all on function public.notify_order(uuid,text,boolean) from public,anon,authenticated,service_role;

create or replace function public.order_placed_notice() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  perform public.notify_order(new.id,'order_placed',true);
  return new;
end;
$$;
revoke all on function public.order_placed_notice() from public,anon,authenticated,service_role;
create trigger orders_placed_notice after insert on public.orders
  for each row when (new.sales_channel='website' and new.status='pending_payment')
  execute function public.order_placed_notice();

-- Once an order is paid, cancelled or expired, "waiting for payment" is old news.
create or replace function public.close_unpaid_notices() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  update public.admin_notifications set acknowledged_at=now()
    where order_id=new.id and event_type in ('order_placed','payment_reported') and acknowledged_at is null;
  return new;
end;
$$;
revoke all on function public.close_unpaid_notices() from public,anon,authenticated,service_role;
create trigger orders_close_unpaid_notices after update of status on public.orders
  for each row when (old.status='pending_payment' and new.status is distinct from old.status)
  execute function public.close_unpaid_notices();

-- The customer says the transfer is made. The bouquet stays reserved for a day
-- while the shop looks at the account. This never marks an order as paid.
create or replace function public.report_payment(p_order uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare ord public.orders%rowtype; due timestamptz;
begin
  select * into ord from public.orders where id=p_order for update;
  if not found or ord.payment_provider<>'bca_transfer' or ord.status<>'pending_payment'
    or ord.transfer_due_at is null then raise exception 'PAYMENT_NOT_OPEN'; end if;
  if ord.payment_reported_at is not null then
    return jsonb_build_object('changed',false,'transfer_due_at',ord.transfer_due_at);
  end if;
  if ord.sales_channel='website' then
    if not exists(select 1 from public.inventory_reservations where order_id=ord.id and status='held')
      then raise exception 'PAYMENT_NOT_OPEN'; end if;
  elsif ord.transfer_due_at<=clock_timestamp() then raise exception 'PAYMENT_NOT_OPEN'; end if;
  due := greatest(ord.transfer_due_at,now()+interval '24 hours');
  update public.orders set payment_reported_at=now(),transfer_due_at=due where id=ord.id;
  update public.inventory_reservations set expires_at=due where order_id=ord.id and status='held';
  insert into public.order_status_events(order_id,event_type,from_state,to_state)
    values (ord.id,'payment_reported',ord.status::text,ord.status::text);
  perform public.notify_order(ord.id,'payment_reported');
  return jsonb_build_object('changed',true,'transfer_due_at',due);
end;
$$;
revoke all on function public.report_payment(uuid) from public,anon,authenticated;
grant execute on function public.report_payment(uuid) to service_role;

-- As before, except that an order nobody has paid for yet is not overdue work.
create or replace function public.enqueue_notification_escalations()
returns integer language plpgsql security definer set search_path = public as $$
declare v_notification record; v_owner record; v_count integer := 0; v_recipients integer;
begin
  for v_notification in
    select n.* from public.admin_notifications n
      cross join public.notification_settings s
      where n.acknowledged_at is null and n.escalated_at is null
        and n.event_type <> 'order_placed'
        and public.work_minutes_between(n.created_at, now()) >= s.acknowledge_after_work_minutes
      for update of n skip locked
  loop
    update public.admin_notifications set escalated_at = now()
      where id = v_notification.id;
    v_recipients := 0;
    for v_owner in select user_id from public.staff_members
      where active and role = 'owner' and notify_paid_orders
    loop
      insert into public.notification_outbox(notification_id, event_key, recipient_user_id, channel)
      values (v_notification.id,
        'escalate:' || v_notification.id::text || ':email:' || v_owner.user_id::text,
        v_owner.user_id, 'email') on conflict (event_key) do nothing;
      v_recipients := v_recipients + 1;
    end loop;
    if v_recipients = 0 then
      insert into public.notification_outbox(notification_id, event_key, channel)
      values (v_notification.id, 'escalate:' || v_notification.id::text || ':email:unconfigured', 'email')
      on conflict (event_key) do nothing;
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.enqueue_notification_escalations()
  from public, anon, authenticated;
grant execute on function public.enqueue_notification_escalations() to service_role;

-- Price, stock and visibility in one save. Only the owner can start a new SKU.
create or replace function public.admin_save_product(p_sku text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  actor uuid := auth.uid(); staff public.staff_members%rowtype;
  old public.products_commerce%rowtype; fresh public.products_commerce%rowtype; created boolean := false;
begin
  select * into staff from public.staff_members where user_id=actor and active for share;
  if not found or (auth.jwt()->>'aal') is distinct from 'aal2'
    or not (staff.role='owner' or (staff.role='store_admin' and staff.can_manage_stock))
    then raise exception 'STAFF_ACCESS_DENIED'; end if;
  if p_sku is null or p_sku !~ '^[A-Z0-9]{2,6}-[0-9]{2,3}$' then raise exception 'INVALID_PRODUCT'; end if;
  select * into old from public.products_commerce where sku=p_sku for update;
  if not found then
    if staff.role<>'owner' or (p_data->>'create') is distinct from 'true' then raise exception 'SKU_UNAVAILABLE'; end if;
    insert into public.products_commerce(sku,price_idr,stock_quantity,active,purchasable)
      values (p_sku,0,0,false,false) returning * into old;
    created := true;
  end if;
  fresh := old;
  fresh.price_idr := coalesce((p_data->>'price_idr')::int,old.price_idr);
  fresh.stock_quantity := coalesce((p_data->>'stock_quantity')::int,old.stock_quantity);
  fresh.active := coalesce((p_data->>'active')::boolean,old.active);
  fresh.purchasable := coalesce((p_data->>'purchasable')::boolean,old.purchasable);
  if fresh.price_idr not between 1000 and 999999000 or fresh.price_idr%1000<>0
    or fresh.stock_quantity not between 0 and 100000 then raise exception 'INVALID_PRODUCT'; end if;
  if fresh.stock_quantity<old.reserved_quantity then raise exception 'STOCK_BELOW_RESERVATIONS'; end if;
  update public.products_commerce set price_idr=fresh.price_idr,stock_quantity=fresh.stock_quantity,
    active=fresh.active,purchasable=fresh.purchasable where sku=p_sku;
  insert into public.audit_events(actor_user_id,action,object_type,before_state,after_state)
    values (actor,case when created then 'product.created' else 'product.updated' end,'product',
      jsonb_build_object('sku',p_sku,'price_idr',old.price_idr,'quantity',old.stock_quantity,'active',old.active,'purchasable',old.purchasable),
      jsonb_build_object('sku',p_sku,'price_idr',fresh.price_idr,'quantity',fresh.stock_quantity,'active',fresh.active,'purchasable',fresh.purchasable));
  return jsonb_build_object('sku',p_sku,'created',created);
end;
$$;
revoke all on function public.admin_save_product(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.admin_save_product(text,jsonb) to authenticated;

-- One Midtrans payment page per order. No card or bank detail is kept here.
create table public.midtrans_payments (
  order_id uuid primary key references public.orders(id) on delete cascade,
  provider_order text unique not null,
  gross_idr integer not null check (gross_idr > 0),
  deadline timestamptz not null,
  checkout_url text,
  state text not null default 'creating' check (state in
    ('creating','open','pending','settled','review','expired','failed')),
  provider_reference text unique,
  channel text,
  checked_at timestamptz,
  created_at timestamptz not null default now()
);
create index midtrans_payments_open_idx on public.midtrans_payments(checked_at)
  where state in ('open','pending');
alter table public.midtrans_payments enable row level security;
revoke all on public.midtrans_payments from public,anon,authenticated,service_role;
grant select,insert,update on public.midtrans_payments to service_role;

-- Called only after the server has asked Midtrans itself. The amount has to
-- match both the payment page and the order, or nothing changes.
create or replace function public.settle_midtrans_payment(p_provider_order text,p_reference text,
  p_channel text,p_gross_idr int) returns jsonb language plpgsql security definer
  set search_path=pg_catalog,public,pg_temp as $$
declare pay public.midtrans_payments%rowtype; ord public.orders%rowtype; result jsonb; late boolean;
begin
  select o.* into ord from public.orders o join public.midtrans_payments m on m.order_id=o.id
    where m.provider_order=p_provider_order for update of o;
  if not found then raise exception 'PAYMENT_NOT_FOUND'; end if;
  select * into pay from public.midtrans_payments where order_id=ord.id for update;
  if pay.state='settled' then
    if pay.provider_reference is distinct from p_reference then raise exception 'PAYMENT_CONFLICT'; end if;
    return jsonb_build_object('order_id',ord.id,'changed',false);
  end if;
  if coalesce(length(p_reference),0) not between 6 and 100 or p_gross_idr is distinct from pay.gross_idr
    or p_gross_idr is distinct from ord.total_idr then raise exception 'PAYMENT_MISMATCH'; end if;
  if ord.status='paid' then
    -- Paid by transfer as well. A person has to return one of the two.
    update public.orders set needs_attention=true,attention_reason='paid_twice' where id=ord.id;
    insert into public.order_status_events(order_id,event_type,from_state,to_state,note)
      values (ord.id,'paid_twice','paid','paid',p_reference);
  elsif ord.sales_channel='website' then
    result := public.commit_order_payment(ord.public_order_number,'settlement',p_reference);
    update public.orders set payment_provider='midtrans' where id=ord.id;
  else
    late := ord.status<>'pending_payment' or ord.transfer_due_at<=now();
    update public.orders set status='paid',payment_status='settlement',paid_at=now(),
      payment_provider='midtrans',payment_reference=p_reference,needs_attention=late,
      attention_reason=case when late then 'late_custom_transfer' end where id=ord.id;
    insert into public.order_status_events(order_id,event_type,from_state,to_state)
      values (ord.id,'paid',ord.status::text,'paid');
  end if;
  update public.midtrans_payments set state='settled',provider_reference=p_reference,channel=left(p_channel,40),
    checkout_url=null,checked_at=now() where order_id=ord.id;
  return jsonb_build_object('order_id',ord.id,'changed',true,'twice',ord.status='paid');
end;
$$;
revoke all on function public.settle_midtrans_payment(text,text,text,int) from public,anon,authenticated;
grant execute on function public.settle_midtrans_payment(text,text,text,int) to service_role;
commit;
