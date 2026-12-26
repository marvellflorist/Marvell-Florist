-- The place a customer marked on the map, how far it is by road, and how much
-- of the delivery fee the shop took off for the size of the order.
begin;
set local lock_timeout = '3s';

alter table public.orders
  add column delivery_lat double precision,
  add column delivery_lng double precision,
  add column delivery_distance_km numeric(5,1),
  add column delivery_saving_idr integer not null default 0,
  add constraint valid_delivery_point check (
    (delivery_lat is null and delivery_lng is null and delivery_distance_km is null) or
    (delivery_method='delivery' and delivery_lat is not null and delivery_lng is not null
      and delivery_lat between -90 and 90 and delivery_lng between -180 and 180
      and (delivery_distance_km is null or delivery_distance_km >= 0))),
  add constraint valid_delivery_saving check (delivery_saving_idr between 0 and 9999999);

-- As before, and it keeps the point and the discount with the order.
create or replace function public.create_bca_checkout(p_customer jsonb,p_items jsonb,
  p_delivery_fee_idr int,p_expected_subtotal_idr int,p_reservation_minutes int,
  p_request uuid,p_hash bytea) returns jsonb language plpgsql security definer
  set search_path=pg_catalog,public,pg_temp as $$
declare
  result jsonb;
  delivery boolean := coalesce(p_customer->>'delivery_method','pickup')='delivery';
  final_fee boolean := delivery and coalesce(p_customer->>'delivery_fee_final','false')='true';
  estimated boolean := delivery and not final_fee;
  low_fee int; high_fee int; saving int := 0;
begin
  if p_request is null or octet_length(p_hash) is distinct from 32
    or coalesce(p_expected_subtotal_idr,0)<=0 then raise exception 'INVALID_CHECKOUT'; end if;
  if final_fee then
    if p_delivery_fee_idr is null or p_delivery_fee_idr not between 0 and 9999999
      then raise exception 'INVALID_FEE'; end if;
    saving := coalesce((p_customer->>'delivery_saving_idr')::int,0);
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
    delivery_low_idr=low_fee,delivery_high_idr=high_fee,delivery_saving_idr=saving,
    delivery_lat=case when delivery then (p_customer->>'delivery_lat')::double precision end,
    delivery_lng=case when delivery then (p_customer->>'delivery_lng')::double precision end,
    delivery_distance_km=case when delivery then (p_customer->>'delivery_distance_km')::numeric end,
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

commit;
