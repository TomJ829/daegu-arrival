-- AI 없이 바로 답한 질문도 채팅 기록에 남긴다. quick인 줄은 하루 질문 수에 넣지 않는다.
alter table public.transit_messages add column quick boolean not null default false;
