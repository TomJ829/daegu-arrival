-- 자주 타는 차. 알림을 받을 때마다 횟수를 센다.
create table public.transit_rides (
  user_id uuid not null references auth.users on delete cascade,
  key text not null,
  ride jsonb not null,
  uses int not null default 1,
  used_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- 정해 둔 요일과 시각마다 받는 알림. next_at은 다음 시각이다.
create table public.transit_routines (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  ride jsonb not null,
  minute int not null check (minute between 0 and 1439),
  days int[] not null check (cardinality(days) between 1 and 7),
  next_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index on public.transit_routines (user_id);
create index on public.transit_routines (next_at);

-- 서버 함수만 읽고 쓴다.
alter table public.transit_rides enable row level security;
alter table public.transit_routines enable row level security;
revoke all on public.transit_rides, public.transit_routines from anon, authenticated;
grant all on public.transit_rides, public.transit_routines to service_role;

-- 정한 시각 10분 전부터 차를 찾도록 조건을 더한다. 같은 이름의 작업을 바꾼다.
select cron.schedule('transit-alerts', '30 seconds', $$
  select net.http_post(
    url := (select value #>> '{}' from public.transit_cache where key = 'project_url') || '/functions/v1/alerts',
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'transit_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000)
  where exists (select 1 from public.transit_alerts where kind <> 'trip' or coalesce((data ->> 'wake')::numeric, 0) <= extract(epoch from now()) * 1000)
     or exists (select 1 from public.transit_routines where next_at <= now() + interval '10 minutes')
$$);
