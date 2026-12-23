-- vault.decrypted_secrets에도 secret이라는 열이 있어, 이름 대신 $1로 받은 값을 가리킨다.
create or replace function public.transit_check_cron_secret(secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'transit_cron_secret' and decrypted_secret = $1);
$$;
