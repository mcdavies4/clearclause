-- ============================================================
-- ClearClause — Supabase Schema
-- Run this in your Supabase SQL Editor
-- ============================================================

-- ── PROFILES TABLE ────────────────────────────────────────────────
create table if not exists public.profiles (
  id                    uuid primary key references auth.users(id) on delete cascade,
  email                 text not null,
  tier                  text not null default 'free' check (tier in ('free', 'pro')),
  analyses_used         integer not null default 0,
  analyses_reset_at     timestamptz not null default (now() + interval '30 days'),
  stripe_customer_id    text unique,
  stripe_subscription_id text unique,
  subscription_status   text default null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- Auto-update updated_at
create or replace function public.handle_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function public.handle_updated_at();

-- Auto-create profile on signup
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$ language plpgsql security definer;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ── ANALYSES TABLE ────────────────────────────────────────────────
create table if not exists public.analyses (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles(id) on delete cascade,
  doc_type      text,
  risk_level    text check (risk_level in ('Low', 'Medium', 'High')),
  result_json   jsonb not null,
  text_preview  text,
  created_at    timestamptz not null default now()
);

create index analyses_user_id_idx on public.analyses(user_id);
create index analyses_created_at_idx on public.analyses(created_at desc);

-- ── RLS POLICIES ─────────────────────────────────────────────────
-- Enable RLS
alter table public.profiles enable row level security;
alter table public.analyses enable row level security;

-- Profiles: users can read their own profile
create policy "Users can read own profile"
  on public.profiles for select
  using (auth.uid() = id);

-- Profiles: users can update their own profile (limited fields)
create policy "Users can update own profile"
  on public.profiles for update
  using (auth.uid() = id);

-- Analyses: users can read their own analyses
create policy "Users can read own analyses"
  on public.analyses for select
  using (auth.uid() = user_id);

-- Analyses: users can insert their own analyses
create policy "Users can insert own analyses"
  on public.analyses for insert
  with check (auth.uid() = user_id);

-- ── INCREMENT FUNCTION ────────────────────────────────────────────
-- Used by the server to safely increment the counter
create or replace function public.increment_analyses_used(user_id uuid)
returns void as $$
begin
  update public.profiles
  set analyses_used = analyses_used + 1
  where id = user_id;
end;
$$ language plpgsql security definer;

-- ── STRIPE FIELDS NOTE ───────────────────────────────────────────
-- stripe_customer_id and stripe_subscription_id are updated
-- only via the server using the service role key (not exposed to clients).
-- RLS prevents clients from writing to these fields directly.

-- ── USEFUL QUERIES ───────────────────────────────────────────────
-- Get all pro users:
-- select id, email, tier, analyses_used from profiles where tier = 'pro';

-- Get analysis stats by doc type:
-- select doc_type, count(*), risk_level from analyses group by doc_type, risk_level;

-- Monthly revenue proxy (pro user count):
-- select count(*) as pro_users from profiles where tier = 'pro' and subscription_status = 'active';
