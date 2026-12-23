-- 여정 알림(kind = 'trip')을 알림 표에 함께 둔다.
alter table public.transit_alerts drop constraint transit_alerts_kind_check;
alter table public.transit_alerts add constraint transit_alerts_kind_check check (kind in ('subway', 'bus', 'trip'));

-- 며칠 뒤의 예약 때문에 함수를 계속 부르지 않도록, 할 일이 있는 알림이 있을 때만 부른다. 같은 이름의 작업을 바꾼다.
select cron.schedule('transit-alerts', '30 seconds', $$
  select net.http_post(
    url := (select value #>> '{}' from public.transit_cache where key = 'project_url') || '/functions/v1/alerts',
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'transit_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000)
  where exists (select 1 from public.transit_alerts where kind <> 'trip' or coalesce((data ->> 'wake')::numeric, 0) <= extract(epoch from now()) * 1000)
$$);
