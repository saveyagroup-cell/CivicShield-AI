-- =====================================================================
--  CivicShield AI · Supabase setup (v3: own users table, no Supabase Auth)
--  Supabase dashboard -> SQL Editor -> New query -> paste -> Run
--  Safe to run again. Contains no demo data.
--
--  If you ran an OLDER version of this file and want a clean start,
--  first run the RESET block below (it deletes the old data).
-- =====================================================================

-- ---------------------------------------------------------------------
-- RESET (only for a clean start; deletes all data). Leave commented if unsure.
-- ---------------------------------------------------------------------
-- drop table if exists public.issue_events, public.issue_confirmations, public.reports,
--   public.issues, public.problem_types, public.profiles, public.app_users cascade;
-- drop function if exists public.submit_report, public.confirm_issue, public.admin_set_status,
--   public.find_similar_issues, public.is_admin, public.make_admin, public.handle_new_user cascade;
-- drop trigger if exists on_auth_user_created on auth.users;

-- ---------------------------------------------------------------------
-- 1. APP USERS: every person who signs up or is added by the admin.
--    Login is checked against this table (username or email + password).
-- ---------------------------------------------------------------------
create table if not exists public.app_users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username ~ '^[a-z0-9_]{3,30}$'),
  full_name text not null check (char_length(full_name) >= 2),
  email text not null unique check (email like '%_@_%.__%'),
  password_hash text not null,
  role text not null default 'citizen' check (role in ('citizen', 'admin')),
  created_at timestamptz not null default now()
);

-- Make an existing user an admin. Run in the SQL Editor, for example:
--   select public.make_admin('your_username');
create or replace function public.make_admin(p_username text)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.app_users set role = 'admin' where username = lower(p_username);
  if not found then
    raise exception 'No user with username %. Create the user first.', p_username;
  end if;
  return 'Admin set for ' || lower(p_username);
end;
$$;

-- ---------------------------------------------------------------------
-- 2. PROBLEM TYPES: added and managed by admins
-- ---------------------------------------------------------------------
create table if not exists public.problem_types (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  label text not null check (char_length(label) >= 3),
  department text not null check (char_length(department) >= 2),
  severity int not null check (severity between 1 and 5),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 3. ISSUES: one consolidated civic problem (many citizen reports)
-- ---------------------------------------------------------------------
create table if not exists public.issues (
  id uuid primary key default gen_random_uuid(),
  problem_key text not null references public.problem_types(key),
  department text not null,
  severity int not null check (severity between 1 and 5),
  status text not null default 'reported' check (status in (
    'reported', 'under_verification', 'verified', 'assigned',
    'in_progress', 'resolution_submitted', 'community_verified', 'closed')),
  lat double precision not null,
  lng double precision not null,
  priority text not null default 'Low' check (priority in ('High', 'Medium', 'Low')),
  priority_score int not null default 0,
  report_count int not null default 1,
  confirm_count int not null default 0,
  cover_photo_url text,
  custom_label text,
  created_by uuid references public.app_users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4. REPORTS: each citizen submission (photo is always required)
-- ---------------------------------------------------------------------
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references public.issues(id) on delete cascade,
  reporter_id uuid references public.app_users(id) on delete set null,
  description text not null check (char_length(description) >= 5),
  lat double precision not null,
  lng double precision not null,
  photo_url text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 5. CONFIRMATIONS: "yeh bhi meri problem hai" (one per user per issue)
-- ---------------------------------------------------------------------
create table if not exists public.issue_confirmations (
  issue_id uuid not null references public.issues(id) on delete cascade,
  user_id uuid not null references public.app_users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (issue_id, user_id)
);

-- ---------------------------------------------------------------------
-- 6. EVENTS: tracking history shown to citizens
-- ---------------------------------------------------------------------
create table if not exists public.issue_events (
  id bigint generated always as identity primary key,
  issue_id uuid not null references public.issues(id) on delete cascade,
  status text not null,
  note text,
  actor_id uuid references public.app_users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.issues add column if not exists custom_label text;

-- System type for citizens who choose "Other" and describe the problem themselves.
-- Admin can rename its label or department later from the admin page.
insert into public.problem_types (key, label, department, severity, active)
values ('other', 'Other', 'General', 2, true)
on conflict (key) do nothing;

create index if not exists issues_problem_idx on public.issues (problem_key, status);
create index if not exists issue_events_issue_idx on public.issue_events (issue_id, created_at);

-- ---------------------------------------------------------------------
-- 7. HELPER FUNCTIONS (distance and priority)
-- ---------------------------------------------------------------------
create or replace function public.distance_m(lat1 float8, lng1 float8, lat2 float8, lng2 float8)
returns float8
language sql
immutable
as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ));
$$;

create or replace function public.calc_priority_score(
  p_severity int, p_reports int, p_confirms int, p_created timestamptz)
returns int
language sql
stable
as $$
  select p_severity * 10
       + least(p_reports + p_confirms, 10) * 3
       + least(greatest(extract(day from (now() - p_created))::int, 0), 14);
$$;

create or replace function public.priority_label(p_score int)
returns text
language sql
immutable
as $$
  select case when p_score >= 50 then 'High' when p_score >= 30 then 'Medium' else 'Low' end;
$$;

-- ---------------------------------------------------------------------
-- 8. BUSINESS FUNCTIONS
--    Only the backend calls these (with the service key). The backend has
--    already checked the login; admin_set_status re-checks the role here.
-- ---------------------------------------------------------------------

-- Remove older versions of these functions (their argument lists changed)
drop function if exists public.find_similar_issues(text, float8, float8);
drop function if exists public.submit_report(uuid, text, text, float8, float8, text, uuid);

-- Open issues of the same type within 50 m (suggested before submitting).
-- For "other" issues the custom label must match too.
create or replace function public.find_similar_issues(
  p_problem_key text, p_lat float8, p_lng float8, p_custom_label text default null)
returns setof public.issues
language sql
stable
as $$
  select i.* from public.issues i
  where i.problem_key = p_problem_key
    and i.status <> 'closed'
    and (p_problem_key <> 'other' or lower(coalesce(i.custom_label, '')) = lower(trim(coalesce(p_custom_label, ''))))
    and public.distance_m(p_lat, p_lng, i.lat, i.lng) <= 50
  order by public.distance_m(p_lat, p_lng, i.lat, i.lng)
  limit 3;
$$;

-- Submit a report: creates a new issue, or adds the report to an existing one
create or replace function public.submit_report(
  p_user_id uuid, p_problem_key text, p_description text, p_lat float8, p_lng float8,
  p_photo_url text, p_issue_id uuid default null, p_custom_label text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  pt public.problem_types%rowtype;
  it public.issues%rowtype;
  new_report_id uuid;
  linked boolean := p_issue_id is not null;
  label text := nullif(trim(coalesce(p_custom_label, '')), '');
begin
  if not exists (select 1 from public.app_users where id = p_user_id) then
    raise exception 'Please log in first' using errcode = '42501';
  end if;
  select * into pt from public.problem_types where key = p_problem_key;
  if not found or not pt.active then
    raise exception 'This problem type is not accepted' using errcode = 'P0001';
  end if;
  if p_problem_key = 'other' and (label is null or char_length(label) < 3 or char_length(label) > 60) then
    raise exception 'Please describe the problem (3 to 60 characters)' using errcode = 'P0001';
  end if;
  if p_problem_key <> 'other' then
    label := null;
  end if;
  if char_length(trim(coalesce(p_description, ''))) < 5 then
    raise exception 'Description must be at least 5 characters' using errcode = 'P0001';
  end if;
  if p_photo_url is null or p_photo_url = '' then
    raise exception 'A photo is required' using errcode = 'P0001';
  end if;
  if p_lat < -90 or p_lat > 90 or p_lng < -180 or p_lng > 180 then
    raise exception 'Location is out of range' using errcode = 'P0001';
  end if;

  if linked then
    select * into it from public.issues where id = p_issue_id for update;
    if not found or it.status = 'closed' or it.problem_key <> p_problem_key
       or (p_problem_key = 'other' and lower(coalesce(it.custom_label, '')) <> lower(coalesce(label, ''))) then
      raise exception 'That issue is not available for linking' using errcode = 'P0001';
    end if;
    update public.issues set report_count = report_count + 1, updated_at = now()
     where id = it.id returning * into it;
  else
    insert into public.issues (problem_key, department, severity, lat, lng, created_by, cover_photo_url, custom_label)
    values (pt.key, pt.department, pt.severity, p_lat, p_lng, p_user_id, p_photo_url, label)
    returning * into it;
  end if;

  insert into public.reports (issue_id, reporter_id, description, lat, lng, photo_url)
  values (it.id, p_user_id, trim(p_description), p_lat, p_lng, p_photo_url)
  returning id into new_report_id;

  update public.issues
     set priority_score = public.calc_priority_score(severity, report_count, confirm_count, created_at),
         updated_at = now()
   where id = it.id returning * into it;
  update public.issues set priority = public.priority_label(priority_score)
   where id = it.id returning * into it;

  insert into public.issue_events (issue_id, status, note, actor_id)
  values (it.id, it.status,
          case when linked then 'Another citizen report was added to this issue'
               else 'Issue reported by a citizen' end,
          p_user_id);

  return jsonb_build_object(
    'status', case when linked then 'linked' else 'created' end,
    'report_id', new_report_id,
    'issue', to_jsonb(it));
end;
$$;

-- "Yeh bhi meri problem hai": once per user per issue
create or replace function public.confirm_issue(p_user_id uuid, p_issue_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  it public.issues%rowtype;
  inserted int;
begin
  if not exists (select 1 from public.app_users where id = p_user_id) then
    raise exception 'Please log in first' using errcode = '42501';
  end if;
  select * into it from public.issues where id = p_issue_id;
  if not found then
    raise exception 'Issue not found' using errcode = 'P0002';
  end if;
  if it.status = 'closed' then
    raise exception 'This issue is already closed' using errcode = 'P0001';
  end if;

  insert into public.issue_confirmations (issue_id, user_id) values (p_issue_id, p_user_id)
  on conflict do nothing;
  get diagnostics inserted = row_count;

  if inserted > 0 then
    update public.issues set confirm_count = confirm_count + 1, updated_at = now()
     where id = p_issue_id returning * into it;
    update public.issues
       set priority_score = public.calc_priority_score(severity, report_count, confirm_count, created_at)
     where id = p_issue_id returning * into it;
    update public.issues set priority = public.priority_label(priority_score)
     where id = p_issue_id returning * into it;
  end if;

  return jsonb_build_object('already_confirmed', inserted = 0, 'issue', to_jsonb(it));
end;
$$;

-- Admin: move an issue to the next tracking status and record it for citizens
create or replace function public.admin_set_status(
  p_user_id uuid, p_issue_id uuid, p_status text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  it public.issues%rowtype;
begin
  if not exists (select 1 from public.app_users where id = p_user_id and role = 'admin') then
    raise exception 'Only admins can change the status' using errcode = '42501';
  end if;
  if p_status not in ('reported', 'under_verification', 'verified', 'assigned',
                      'in_progress', 'resolution_submitted', 'community_verified', 'closed') then
    raise exception 'Invalid status' using errcode = 'P0001';
  end if;

  update public.issues set status = p_status, updated_at = now()
   where id = p_issue_id returning * into it;
  if not found then
    raise exception 'Issue not found' using errcode = 'P0002';
  end if;

  insert into public.issue_events (issue_id, status, note, actor_id)
  values (p_issue_id, p_status, nullif(trim(coalesce(p_note, '')), ''), p_user_id);

  return to_jsonb(it);
end;
$$;

-- Admin: delete an issue with all its reports, confirmations and history.
-- Returns the photo URLs so the backend can remove the files from storage.
create or replace function public.admin_delete_issue(p_user_id uuid, p_issue_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  photos text[];
begin
  if not exists (select 1 from public.app_users where id = p_user_id and role = 'admin') then
    raise exception 'Only admins can delete issues' using errcode = '42501';
  end if;
  select coalesce(array_agg(photo_url), '{}') into photos
    from public.reports where issue_id = p_issue_id;
  if not exists (select 1 from public.issues where id = p_issue_id) then
    raise exception 'Issue not found' using errcode = 'P0002';
  end if;
  delete from public.issues where id = p_issue_id;  -- cascades to reports, confirmations, events
  return jsonb_build_object('deleted', true, 'photos', to_jsonb(photos));
end;
$$;

-- ---------------------------------------------------------------------
-- 9. SECURITY
--    The browser never talks to the database. It talks to the backend,
--    and the backend uses the SERVICE key. So: no table or function is
--    open to anon/authenticated, and RLS is on everywhere.
-- ---------------------------------------------------------------------
alter table public.app_users enable row level security;
alter table public.problem_types enable row level security;
alter table public.issues enable row level security;
alter table public.reports enable row level security;
alter table public.issue_confirmations enable row level security;
alter table public.issue_events enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all functions in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- ---------------------------------------------------------------------
-- 10. PHOTO STORAGE: public bucket "issue-photos" (photos can be viewed
--     by anyone with the link; uploads go through the backend only)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('issue-photos', 'issue-photos', true)
on conflict (id) do update set public = true;

-- =====================================================================
--  DONE. Next steps:
--  1. Run:  select public.make_admin('your_username');  (after you sign up)
--  2. Copy SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY into backend/.env
-- =====================================================================
