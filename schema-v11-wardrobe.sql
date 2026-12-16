-- WhatsWear: wardrobe, outfits, taste, haircuts, trips, shopping gaps
create table if not exists public.wear_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  photo_path text,
  name text not null default 'Item' check (length(name) <= 80),
  category text not null default 'top' check (category in ('top','bottom','shoes','socks','outerwear','scarf','accessory','eastern','formal','sports','other')),
  subtype text check (length(subtype) <= 40),
  colors text[] not null default '{}',
  pattern text check (length(pattern) <= 30),
  style text not null default 'western' check (style in ('western','eastern','formal','sports')),
  formality smallint not null default 2 check (formality between 1 and 5),
  warmth smallint not null default 2 check (warmth between 1 and 5),
  is_special boolean not null default false,
  status text not null default 'clean' check (status in ('clean','dirty','dhobi','retired')),
  notes text check (length(notes) <= 400),
  tagged boolean not null default false,
  times_worn int not null default 0,
  last_worn date,
  score real not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists wear_items_user_idx on public.wear_items(user_id);

create table if not exists public.wear_outfits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null,
  occasion text check (length(occasion) <= 140),
  item_ids uuid[] not null default '{}',
  reason text check (length(reason) <= 500),
  status text not null default 'planned' check (status in ('planned','worn','skipped')),
  rating smallint check (rating between -1 and 1),
  feedback text check (length(feedback) <= 400),
  source text not null default 'auto' check (source in ('auto','ai','manual')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, date)
);

create table if not exists public.wear_prefs (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  taste text not null default '' check (length(taste) <= 3000),
  likes jsonb not null default '[]',
  haircut_every int not null default 21 check (haircut_every between 7 and 90),
  last_haircut date,
  haircut_style text check (length(haircut_style) <= 120),
  repeat_gap int not null default 7 check (repeat_gap between 1 and 30),
  friday_eastern boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.wear_haircuts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  date date not null default current_date,
  style text check (length(style) <= 120),
  created_at timestamptz not null default now()
);

create table if not exists public.wear_trips (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  place text not null check (length(place) <= 120),
  lat real, lon real,
  start_date date not null, end_date date not null,
  purpose text check (length(purpose) <= 200),
  weather jsonb, packing jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.wear_shopping (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (length(title) <= 120),
  reason text check (length(reason) <= 300),
  priority text not null default 'normal' check (priority in ('high','normal','low')),
  status text not null default 'want' check (status in ('want','bought','dismissed')),
  source text not null default 'ai',
  created_at timestamptz not null default now()
);

do $$ declare t text; begin
  foreach t in array array['wear_items','wear_outfits','wear_prefs','wear_haircuts','wear_trips','wear_shopping'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wardrobe', 'wardrobe', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
drop policy if exists "own wardrobe read" on storage.objects;
create policy "own wardrobe read" on storage.objects for select to authenticated using (bucket_id = 'wardrobe' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "own wardrobe write" on storage.objects;
create policy "own wardrobe write" on storage.objects for insert to authenticated with check (bucket_id = 'wardrobe' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "own wardrobe delete" on storage.objects;
create policy "own wardrobe delete" on storage.objects for delete to authenticated using (bucket_id = 'wardrobe' and (storage.foldername(name))[1] = (select auth.uid())::text);
