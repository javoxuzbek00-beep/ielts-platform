-- ============================================================
-- O'quvchilarning fikr-mulohazasi (saytdagi "Fikr bildirish")
-- Supabase → SQL Editor → shu qismni joylab, "Run" bosing. Qayta ishga tushirish xavfsiz.
-- Xabarlarni o'qish: Supabase → Table Editor → feedback.
-- ============================================================
create table if not exists public.feedback (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  kind        text not null default 'other',          -- idea | bug | other
  message     text not null,
  contact     text not null default '',               -- ixtiyoriy: Telegram yoki telefon
  user_id     uuid references auth.users(id) on delete set null,
  login       text,
  lang        text not null default 'uz',
  page        text not null default '',
  ua          text not null default '',
  ip_hash     text not null default '',               -- IP emas, faqat tuzli xesh (spam chegarasi uchun)
  constraint feedback_message_len check (char_length(message) between 3 and 2000)
);
alter table public.feedback add column if not exists rating smallint check (rating between 1 and 5);
alter table public.feedback add column if not exists device text not null default '';
alter table public.feedback alter column message drop not null;
alter table public.feedback drop constraint if exists feedback_message_len;
create index if not exists feedback_ip_idx on public.feedback (ip_hash, created_at desc);

alter table public.feedback enable row level security;
revoke all on table public.feedback from anon;
revoke all on table public.feedback from authenticated;
grant select, insert, delete on table public.feedback to service_role;
grant usage, select on all sequences in schema public to service_role;
