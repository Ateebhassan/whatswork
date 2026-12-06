-- WhatsWork v10: a ready-to-paste caption for each college post, written by the worker from the uploaded design
create table if not exists public.post_captions (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  item_key text not null check (length(item_key) <= 200),
  post_date date not null,
  caption text check (length(caption) <= 6000),
  flag text check (length(flag) <= 1000),
  status text not null default 'ready' check (status in ('working','ready','error')),
  error text check (length(error) <= 500),
  updated_at timestamptz not null default now(),
  primary key (user_id, item_key)
);
alter table public.post_captions enable row level security;
drop policy if exists "own captions" on public.post_captions;
create policy "own captions" on public.post_captions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
do $$ begin alter publication supabase_realtime add table public.post_captions; exception when duplicate_object then null; end $$;
