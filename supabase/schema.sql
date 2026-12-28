-- WhoopFree Supabase schema (optional; app runs on localStorage without this)
-- Run in Supabase SQL editor, then wire keys in a future sync step.
-- No secrets belong in this repo.

create table if not exists public.whoop_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz,
  source text,
  samples int,
  avg_bpm int,
  max_bpm int,
  resting_hr int,
  rmssd_ms numeric,
  strain numeric,
  recovery int,
  created_at timestamptz default now()
);

create table if not exists public.whoop_sleep (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  night date not null,
  hours_slept numeric not null,
  hours_needed numeric default 8,
  score int generated always as (least(100, round(100 * hours_slept / hours_needed))) stored,
  created_at timestamptz default now(),
  unique (owner_id, night)
);

create table if not exists public.whoop_baselines (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  age int,
  baseline_rmssd_ms numeric,
  baseline_resting_hr int,
  updated_at timestamptz default now()
);

-- Raw samples for future historical-drain import (RR/HR time series)
create table if not exists public.whoop_samples (
  id bigint generated always as identity primary key,
  session_id uuid references public.whoop_sessions(id) on delete cascade,
  ts timestamptz not null,
  bpm int,
  rr_ms numeric
);
create index if not exists whoop_samples_session_ts on public.whoop_samples(session_id, ts);

alter table public.whoop_sessions enable row level security;
alter table public.whoop_sleep enable row level security;
alter table public.whoop_baselines enable row level security;
alter table public.whoop_samples enable row level security;

create policy "own sessions" on public.whoop_sessions
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "own sleep" on public.whoop_sleep
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "own baselines" on public.whoop_baselines
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "own samples" on public.whoop_samples
  for all using (exists (select 1 from public.whoop_sessions s
                          where s.id = session_id and s.owner_id = auth.uid()))
  with check (exists (select 1 from public.whoop_sessions s
                      where s.id = session_id and s.owner_id = auth.uid()));

-- v2 additions: daily manual/journal, sleep detail, history records
create table if not exists public.whoop_daily (
  owner_id uuid references auth.users(id) on delete cascade,
  day date not null,
  spo2 numeric, skin_temp_c numeric, respiratory_rate numeric,
  steps int, strength_min int, vo2max numeric, lean_mass_pct numeric,
  journal jsonb default '{}'::jsonb,
  recovery int, day_strain numeric, sleep_performance int,
  whoopfree_age numeric, pace_of_aging numeric,
  primary key (owner_id, day)
);
create table if not exists public.whoop_history_records (
  owner_id uuid references auth.users(id) on delete cascade,
  ts timestamptz not null,
  bpm int, rr_ms numeric[], skin_temp_c numeric, accel jsonb,
  spo2_raw jsonb, temp_raw int, resp_raw int,
  primary key (owner_id, ts)
);
alter table public.whoop_daily enable row level security;
alter table public.whoop_history_records enable row level security;
create policy "own daily" on public.whoop_daily
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "own history" on public.whoop_history_records
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

-- v3 cloud sync: daily_metrics gated by secret sync-code hash (personal single-user)
-- Browser uses anon key (public-ish) + header x-sync-hash = sha256(sync code).
-- RLS only allows rows whose sync_code_hash matches that header, so knowing the
-- anon key alone reveals nothing; you also need the long random sync code.
-- Keep sync code >=16 random chars, same on every device, never commit it.
create table if not exists public.daily_metrics (
  sync_code_hash text not null check (length(sync_code_hash) = 64),
  metric_date date not null,
  device text not null default 'whoop',
  recovery int, hrv_rmssd_ms numeric, resting_hr int, strain numeric,
  sleep_performance int, sleep_hours numeric, sleep_need numeric,
  sleep_stages jsonb, respiratory_rate numeric, spo2 numeric,
  skin_temp_c numeric, steps int, journal jsonb default '{}'::jsonb,
  payload jsonb default '{}'::jsonb,
  updated_at timestamptz default now(),
  primary key (sync_code_hash, metric_date, device)
);
create index if not exists daily_metrics_date_idx on public.daily_metrics (sync_code_hash, metric_date desc);
alter table public.daily_metrics enable row level security;
drop policy if exists "sync code read" on public.daily_metrics;
drop policy if exists "sync code write" on public.daily_metrics;
create policy "sync code read" on public.daily_metrics for select
  using (sync_code_hash = coalesce(current_setting('request.headers', true)::json ->> 'x-sync-hash', ''));
create policy "sync code write" on public.daily_metrics for all
  using (sync_code_hash = coalesce(current_setting('request.headers', true)::json ->> 'x-sync-hash', ''))
  with check (sync_code_hash = coalesce(current_setting('request.headers', true)::json ->> 'x-sync-hash', ''));
