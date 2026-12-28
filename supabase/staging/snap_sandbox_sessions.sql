-- Staging only. Sandbox responses must never change paid orders, stock or revenue.
create table public.snap_sandbox_sessions (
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
alter table public.snap_sandbox_sessions enable row level security;
revoke all on public.snap_sandbox_sessions from public,anon,authenticated,service_role;
grant select,insert,update on public.snap_sandbox_sessions to service_role;
