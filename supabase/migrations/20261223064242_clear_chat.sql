-- 채팅 기록 지우기. 하루 질문 수는 transit_messages로 세므로, 최근 하루의 질문은 내용만 지우고 숨긴 줄로 남긴다.
alter table public.transit_messages add column hidden boolean not null default false;

drop policy "자기 대화 보기" on public.transit_messages;
create policy "자기 대화 보기" on public.transit_messages for select to authenticated using ((select auth.uid()) = user_id and not hidden);

create function public.transit_clear_chat() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'login required'; end if;
  delete from public.transit_turns where user_id = auth.uid(); -- AI가 기억하는 대화
  delete from public.transit_messages where user_id = auth.uid() and (role <> 'user' or created_at < now() - interval '1 day');
  update public.transit_messages set content = '', hidden = true where user_id = auth.uid();
end $$;
revoke execute on function public.transit_clear_chat() from public, anon;
grant execute on function public.transit_clear_chat() to authenticated;
