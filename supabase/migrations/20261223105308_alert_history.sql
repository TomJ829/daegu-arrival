-- 지난 알림 기록. 알림이 생기거나 없어질 때 DB가 스스로 남기므로 어디서 예약하거나 취소해도 빠지지 않는다.
create table public.transit_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  alert_id bigint not null unique,
  kind text not null,
  target text not null,
  label text not null,
  data jsonb not null, -- 다시 예약할 때 쓸 값만. 좌표와 길 모양은 넣지 않는다.
  at timestamptz, -- 지하철과 여정의 도착 시각
  status text check (status in ('done', 'cancelled', 'lost')), -- 비어 있으면 아직 알리는 중
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index on public.transit_history (user_id, id desc);

alter table public.transit_history enable row level security;
revoke all on public.transit_history from anon, authenticated;
grant all on public.transit_history to service_role;
grant select on public.transit_history to authenticated;
create policy "자기 알림 기록 보기" on public.transit_history for select to authenticated using ((select auth.uid()) = user_id);

create function public.transit_history_data(a public.transit_alerts) returns jsonb
language sql immutable set search_path = '' as $$
  select case a.kind
    when 'bus' then jsonb_strip_nulls(jsonb_build_object('stop_id', a.data -> 'stop_id', 'route_no', a.data -> 'route_no', 'direction', a.data -> 'direction'))
    when 'trip' then jsonb_strip_nulls(jsonb_build_object('from', a.data #> '{trip,from}', 'to', a.data #> '{trip,to}'))
    else '{}'::jsonb end;
$$;
create function public.transit_history_at(a public.transit_alerts) returns timestamptz
language sql immutable set search_path = '' as $$
  select to_timestamp((case a.kind when 'subway' then a.data ->> 'at' when 'trip' then a.data ->> 'end' end)::numeric / 1000);
$$;

create function public.transit_log_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    -- 같은 차를 다시 예약하면 서버가 앞의 알림을 지우고 새로 넣는다. 취소로 보이지 않게 한 줄로 합친다.
    delete from public.transit_history where user_id = new.user_id and kind = new.kind and target = new.target
      and status = 'cancelled' and ended_at > now() - interval '10 seconds';
    insert into public.transit_history (user_id, alert_id, kind, target, label, data, at, created_at)
    values (new.user_id, new.id, new.kind, new.target, new.label, public.transit_history_data(new), public.transit_history_at(new), new.created_at);
    return null;
  end if;
  update public.transit_history set ended_at = now(), at = coalesce(public.transit_history_at(old), at), status = case
    when auth.uid() is not null then case when old.pending = '{-1}' and old.kind <> 'trip' then 'done' else 'cancelled' end -- 화면에서 취소
    when old.kind = 'trip' then case when old.data ->> 'stage' = 'go' and (old.data ->> 'end')::numeric <= extract(epoch from now()) * 1000 + 180000 then 'done' else 'cancelled' end
    when old.pending = '{-1}' then 'done' -- 도착해서 탔는지 물은 뒤
    when old.kind = 'subway' and (old.data ->> 'at')::numeric <= extract(epoch from now()) * 1000 then 'done'
    when old.kind = 'bus' and (coalesce((old.data ->> 'misses')::int, 0) > 0 or coalesce((old.data ->> 'seek')::boolean, false)) then 'lost' -- 버스가 조회되지 않음
    else 'cancelled' end
  where alert_id = old.id;
  return null;
end $$;
revoke all on function public.transit_log_alert(), public.transit_history_data(public.transit_alerts), public.transit_history_at(public.transit_alerts) from public, anon, authenticated;
create trigger transit_log_alert after insert or delete on public.transit_alerts for each row execute function public.transit_log_alert();

-- 지금 예약돼 있는 알림부터 기록한다.
insert into public.transit_history (user_id, alert_id, kind, target, label, data, at, created_at)
select a.user_id, a.id, a.kind, a.target, a.label, public.transit_history_data(a), public.transit_history_at(a), a.created_at from public.transit_alerts a order by a.id;

select cron.schedule('transit-history-cleanup', '40 19 * * *', $$
  delete from public.transit_history where created_at < now() - interval '90 days' and ended_at is not null;
$$);
