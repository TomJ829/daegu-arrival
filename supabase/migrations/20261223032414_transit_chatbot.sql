-- 대구 도착 알림 챗봇. 다른 앱의 표와 겹치지 않게 이름을 transit_으로 시작한다.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create table public.transit_messages (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role in ('user', 'bot')),
  content text not null,
  created_at timestamptz not null default now()
);
create index on public.transit_messages (user_id, id);

-- AI에게 다시 보내는 대화 기록 (도구 호출 포함). 서버만 본다.
create table public.transit_turns (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  contents jsonb not null,
  created_at timestamptz not null default now()
);
create index on public.transit_turns (user_id, id);

create table public.transit_favorites (
  user_id uuid not null references auth.users on delete cascade,
  route_no text not null,
  stop_id text not null,
  stop_name text not null,
  primary key (user_id, route_no)
);

create table public.transit_alerts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('subway', 'bus')),
  target text not null,
  label text not null,
  data jsonb not null,
  pending int[] not null,
  created_at timestamptz not null default now(),
  unique (user_id, kind, target)
);

create table public.transit_push (
  endpoint text primary key,
  user_id uuid not null references auth.users on delete cascade,
  p256dh text not null,
  auth text not null
);
create index on public.transit_push (user_id);

create table public.transit_cache (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- 권한: 사용자는 자기 대화와 알림을 보고, 자기 알림을 취소할 수만 있다. 나머지는 서버가 한다.
do $$
declare t text;
begin
  foreach t in array array['messages', 'turns', 'favorites', 'alerts', 'push', 'cache'] loop
    execute format('alter table public.transit_%s enable row level security', t);
    execute format('revoke all on public.transit_%s from anon, authenticated', t);
    execute format('grant all on public.transit_%s to service_role', t);
  end loop;
end $$;

grant select on public.transit_messages to authenticated;
grant select, delete on public.transit_alerts to authenticated;

create policy "자기 대화 보기" on public.transit_messages for select to authenticated using ((select auth.uid()) = user_id);
create policy "자기 알림 보기" on public.transit_alerts for select to authenticated using ((select auth.uid()) = user_id);
create policy "자기 알림 취소" on public.transit_alerts for delete to authenticated using ((select auth.uid()) = user_id);

-- 푸시 등록. 한 기기에서 계정을 바꾸면 새 계정으로 옮긴다.
create function public.transit_save_push(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'login required'; end if;
  if length(p_endpoint) > 2000 or length(p_p256dh) > 200 or length(p_auth) > 100 then raise exception 'too long'; end if;
  insert into public.transit_push (endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create function public.transit_remove_push(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.transit_push where endpoint = p_endpoint and user_id = auth.uid();
$$;

revoke all on function public.transit_save_push(text, text, text), public.transit_remove_push(text) from public, anon;
grant execute on function public.transit_save_push(text, text, text), public.transit_remove_push(text) to authenticated;

-- 새 메시지와 알림 변화를 채팅 화면에 바로 보여준다.
alter publication supabase_realtime add table public.transit_messages;

-- 예약 작업만 alerts 함수를 부를 수 있게 하는 비밀 값. DB 안에서 만들어 밖에 드러나지 않는다.
select vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'transit_cron_secret');

create function public.transit_check_cron_secret(secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'transit_cron_secret' and decrypted_secret = secret);
$$;
revoke all on function public.transit_check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.transit_check_cron_secret(text) to service_role;

-- 예약된 알림이 있을 때만 함수를 부른다.
select cron.schedule('transit-alerts', '30 seconds', $$
  select net.http_post(
    url := (select value #>> '{}' from public.transit_cache where key = 'project_url') || '/functions/v1/alerts',
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'transit_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000)
  where exists (select 1 from public.transit_alerts)
$$);

-- 오래된 대화와 예약 작업 기록을 매일 지운다 (한국 시간 새벽 4시 30분).
select cron.schedule('transit-cleanup', '30 19 * * *', $$
  delete from public.transit_messages where created_at < now() - interval '30 days';
  delete from public.transit_turns where created_at < now() - interval '2 days';
  delete from cron.job_run_details where end_time < now() - interval '2 days'
    and jobid in (select jobid from cron.job where jobname like 'transit-%');
$$);
