-- One site sends order emails.
--
-- The shop used to run on Netlify, and that copy still wakes up every five
-- minutes and asks for order emails to send. It only knows one kind, "your
-- payment has arrived", so it would tell somebody who has just ordered that
-- they have paid. The shop now asks through claim_order_mail. The old door
-- stays, because the old copy keeps knocking, and there is nothing behind it.
begin;
set local lock_timeout = '3s';

create or replace function public.claim_order_mail(p_order_id uuid default null,p_limit integer default 10)
returns setof public.notification_outbox language plpgsql security definer
set search_path=pg_catalog,public,pg_temp as $$
begin
  return query
  with claimed as (
    select b.id from public.notification_outbox b
    join public.admin_notifications n on n.id = b.notification_id
    where (p_order_id is null or n.order_id = p_order_id)
      and b.next_attempt_at <= now()
      and (b.state in ('pending','failed')
        or (b.state = 'sending' and b.lease_until < now()))
      and b.attempts < 8
    order by b.created_at
    for update of b skip locked limit greatest(1, least(p_limit, 25))
  )
  update public.notification_outbox b
    set state = 'sending', lease_until = now() + interval '5 minutes', attempts = b.attempts + 1
  from claimed where b.id = claimed.id returning b.*;
end;
$$;
revoke all on function public.claim_order_mail(uuid,integer) from public,anon,authenticated;
grant execute on function public.claim_order_mail(uuid,integer) to service_role;

create or replace function public.claim_notification_outbox(p_order_id uuid default null,p_limit integer default 10)
returns setof public.notification_outbox language plpgsql security definer
set search_path=pg_catalog,public,pg_temp as $$
begin
  return;
end;
$$;
revoke all on function public.claim_notification_outbox(uuid,integer) from public,anon,authenticated;
grant execute on function public.claim_notification_outbox(uuid,integer) to service_role;
commit;
