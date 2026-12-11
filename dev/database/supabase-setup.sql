-- ============================================================
-- IELTS Vocab Arena — umumiy so'z bazasi (AI kesh)
-- Supabase → SQL Editor → New query → shu faylni to'liq joylab, "Run" bosing.
-- Bir necha marta ishga tushirsangiz ham xavfsiz (mavjud narsalar buzilmaydi).
-- ============================================================

create table if not exists public.word_cache (
  word_key          text primary key,                 -- kichik harfdagi so'z: "take into account"
  word              text not null,
  phonetic          text not null default '',
  en_meaning        text not null,
  uz_meaning        text not null,
  context_sentence  text not null default '',
  source            text not null default 'enrich',   -- enrich | scan-enrich | seed
  reviewed          boolean not null default false,   -- ustoz tekshirgan bo'lsa true
  created_at        timestamptz not null default now(),

  -- So'z formati serverda (api/ai.js → isCacheable) tekshiriladi; bu yerda faqat uzunlik
  constraint word_key_len check (char_length(word_key) between 1 and 60)
);

-- Xavfsizlik: RLS yoqiladi va hech qanday ochiq siyosat berilmaydi.
-- Demak, brauzer (anon kalit) jadvalni o'qiy ham, yoza ham olmaydi —
-- faqat Vercel'dagi server service_role kaliti orqali ishlaydi.
alter table public.word_cache enable row level security;

-- Yangi Supabase loyihalarida jadvallarga API ruxsati avtomatik berilmaydi (aks holda 403 xatosi).
-- Ruxsat faqat serverning service_role roliga beriladi; anon/authenticated (brauzer) kira olmaydi.
grant usage on schema public to service_role;
grant select, insert, update on table public.word_cache to service_role;
revoke all on table public.word_cache from anon, authenticated;

-- Tekshirish uchun: nechta so'z yig'ilgani
-- select count(*) as sozlar, count(*) filter (where reviewed) as tekshirilgan from public.word_cache;


-- ============================================================
-- 2-QISM: SHAXSIY PROFIL — har foydalanuvchining o'z lug'ati, XP va statistikasi
--   * word_cache (umumiy AI bazasi) bilan ARALASHMAYDI: alohida jadval, user_id bo'yicha.
--   * O'quvchining o'z tarjimasi faqat shu yerda turadi, word_cache'ga hech qachon yozilmaydi.
--   * RLS: har kim faqat o'z qatorini (user_id = auth.uid()) ko'radi; anon umuman kira olmaydi.
--   * Server (service_role) himoyalar bilan yozadi; nusxalar faqat server orqali.
-- Bir necha marta ishga tushirsangiz ham xavfsiz.
-- ============================================================
create table if not exists public.user_data (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  login       text not null default '',
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table public.user_data enable row level security;

drop policy if exists "own row select" on public.user_data;
drop policy if exists "own row insert" on public.user_data;
drop policy if exists "own row update" on public.user_data;
create policy "own row select" on public.user_data for select to authenticated using (auth.uid() = user_id);
create policy "own row insert" on public.user_data for insert to authenticated with check (auth.uid() = user_id);
create policy "own row update" on public.user_data for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

revoke all on table public.user_data from anon;
revoke all on table public.user_data from authenticated;
grant select, insert, update on table public.user_data to authenticated;
grant select, insert, update, delete on table public.user_data to service_role;

-- Zaxira nusxalar (bepul tarifda Supabase backup yo'q): har 6 soatda, oxirgi 8 tasi
create table if not exists public.user_data_versions (
  id        bigint generated always as identity primary key,
  user_id   uuid not null references auth.users(id) on delete cascade,
  data      jsonb not null,
  words     integer not null default 0,
  saved_at  timestamptz not null default now()
);
create index if not exists user_data_versions_user_idx on public.user_data_versions (user_id, saved_at desc);

alter table public.user_data_versions enable row level security;
drop policy if exists "own versions select" on public.user_data_versions;
create policy "own versions select" on public.user_data_versions for select to authenticated using (auth.uid() = user_id);

revoke all on table public.user_data_versions from anon;
revoke all on table public.user_data_versions from authenticated;
grant select on table public.user_data_versions to authenticated;
grant select, insert, delete on table public.user_data_versions to service_role;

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
