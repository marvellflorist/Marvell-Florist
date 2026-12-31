-- Every button and link press on the storefront, for visitors who allow
-- analytics, and one report that leaves the shop's own phones out.
alter table public.marketing_events drop constraint if exists marketing_events_event_name_check;
alter table public.marketing_events add constraint marketing_events_event_name_check check (event_name in (
  'page_view','view_collection','view_item','search','wishlist_add','wishlist_remove',
  'add_to_cart','remove_from_cart','begin_checkout','delivery_details_complete',
  'payment_started','checkout_error','purchase','refund','account_create',
  'account_sign_in','newsletter_signup','whatsapp_click','consultation_start','click'));

-- Days are Batam days, both ends included.
create or replace function public.marketing_report(p_from date, p_to date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with team as (
    select distinct visitor_id from public.marketing_sessions
    where first_touch->>'source' = 'team' or last_touch->>'source' = 'team'
  ), s as (
    select ms.* from public.marketing_sessions ms
    where (ms.started_at at time zone 'Asia/Jakarta')::date between p_from and p_to
      and not exists (select 1 from team t where t.visitor_id = ms.visitor_id)
  ), e as (
    select me.*, s.visitor_id,
      case when s.first_touch->>'source' not in ('direct','unknown') then s.first_touch->>'source'
           when s.referrer_category <> 'direct' then s.referrer_category else 'direct' end as came_from
    from public.marketing_events me join s on s.id = me.session_id
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'visitors', (select count(distinct visitor_id) from s),
    'visits', (select count(*) from s),
    'by_source', (select coalesce(jsonb_agg(x), '[]') from (
      select came_from, count(distinct visitor_id) visitors,
        count(distinct visitor_id) filter (where event_name in ('view_item') or (event_name='page_view' and properties->>'path' like '/product%')) saw_a_product,
        count(distinct visitor_id) filter (where event_name = 'whatsapp_click') tapped_whatsapp,
        count(distinct visitor_id) filter (where event_name = 'add_to_cart') added_to_bag,
        count(distinct visitor_id) filter (where event_name = 'begin_checkout') began_checkout
      from e group by 1 order by 2 desc) x),
    'products', (select coalesce(jsonb_agg(x), '[]') from (
      select properties->>'item' item, count(distinct visitor_id) filter (where event_name='view_item') viewers,
        count(*) filter (where event_name='whatsapp_click') whatsapp
      from e where properties ? 'item' and event_name in ('view_item','whatsapp_click') group by 1 order by 2 desc limit 20) x),
    'collections', (select coalesce(jsonb_agg(x), '[]') from (
      select properties->>'path' path, properties->>'collection_id' collection, count(distinct visitor_id) viewers
      from e where event_name='view_collection' group by 1,2 order by 3 desc limit 20) x),
    'buttons', (select coalesce(jsonb_agg(x), '[]') from (
      select properties->>'path' path, properties->>'area' area, properties->>'name' name, properties->>'to' goes_to,
        properties->>'item' item, count(*) taps, count(distinct visitor_id) people
      from e where event_name='click' group by 1,2,3,4,5 order by 6 desc limit 40) x),
    'whatsapp', (select coalesce(jsonb_agg(x), '[]') from (
      select properties->>'path' path, properties->>'area' area, properties->>'item' item, count(*) taps
      from e where event_name='whatsapp_click' group by 1,2,3 order by 4 desc limit 20) x),
    'searches', (select coalesce(jsonb_agg(x), '[]') from (
      select properties->>'item' looked_for, count(*) times from e where event_name='search' group by 1 order by 2 desc limit 20) x),
    'checkout_errors', (select coalesce(jsonb_agg(x), '[]') from (
      select properties->>'error_code' code, count(*) times from e where event_name='checkout_error' group by 1 order by 2 desc) x),
    'newsletter', (select count(*) from e where event_name='newsletter_signup'),
    'orders', (select coalesce(jsonb_agg(x), '[]') from (
      select sales_channel, count(*) placed, count(*) filter (where paid_at is not null) paid,
        coalesce(sum(total_idr) filter (where paid_at is not null), 0) paid_idr
      from public.orders where (created_at at time zone 'Asia/Jakarta')::date between p_from and p_to group by 1) x)
  );
$$;
revoke all on function public.marketing_report(date, date) from public, anon, authenticated;
grant execute on function public.marketing_report(date, date) to service_role;
