-- WhatsWork v8: things the WhatsApp check-in found (reminders, missed calls, replies owed, your own promises)
-- Written by Claude's scheduled WhatsApp check-in; shown on the Today dashboard; the worker pushes reminders when they are due.

create table if not exists public.wa_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null default 'reminder' check (kind in ('reminder', 'call', 'reply', 'promise', 'info')),
  title text not null check (length(trim(title)) between 1 and 160),
  detail text check (length(detail) <= 600),
  chat text check (length(chat) <= 80),
  due_at timestamptz,
  priority text not null default 'normal' check (priority in ('urgent', 'normal')),
  status text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  dedupe_key text check (length(dedupe_key) <= 200),
  reminded_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists wa_items_user_idx on public.wa_items(user_id, status, due_at);
create unique index if not exists wa_items_dedupe_idx on public.wa_items(user_id, dedupe_key) where dedupe_key is not null;

alter table public.wa_items enable row level security;
drop policy if exists "own wa items" on public.wa_items;
create policy "own wa items" on public.wa_items for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

do $$ begin alter publication supabase_realtime add table public.wa_items; exception when duplicate_object then null; end $$;
