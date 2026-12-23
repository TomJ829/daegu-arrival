-- 여정의 길 모양. 예약한 기기가 아니어도 지도를 볼 수 있게 알림과 함께 두고, 알림이 끝나면 같이 지워진다.
alter table public.transit_alerts add column map jsonb;
