-- 끝난 알림 기록은 사용자가 직접 지울 수 있다. 알리는 중인 것은 끝난 뒤에 지운다.
grant delete on public.transit_history to authenticated;
create policy "자기 알림 기록 지우기" on public.transit_history for delete to authenticated using ((select auth.uid()) = user_id and status is not null);
