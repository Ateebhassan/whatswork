-- WhatsWork v9: a WhatsApp item can carry a ready-made job (design or video) to hand to the team in one tap
alter table public.wa_items
  add column if not exists job_role text check (job_role in ('designer','editor')),
  add column if not exists job_title text check (length(job_title) <= 140),
  add column if not exists job_brief text check (length(job_brief) <= 2000),
  add column if not exists job_client text check (job_client in ('ailc','superior','ceo','chamber','tariq','other')),
  add column if not exists job_due date,
  add column if not exists job_id uuid references public.team_jobs(id) on delete set null;
