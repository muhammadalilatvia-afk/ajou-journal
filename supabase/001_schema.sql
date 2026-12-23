-- =============================================================================
-- AJOU University in Tashkent — Student Research Journal
-- Migration 001: tables, Row-Level Security, storage bucket, RPC functions.
--
-- Run once in Supabase → SQL Editor → New query → paste → Run.
-- Safe to re-run: every object is created with IF NOT EXISTS / OR REPLACE.
--
-- Security model
--   * Only student IDs listed in public.student_whitelist can create an account.
--     This is enforced by a trigger on auth.users, so it also blocks sign-ups
--     made directly against the Auth API (not only through the website).
--   * Students read and change only their own submissions; every change goes
--     through SECURITY DEFINER functions that check who is calling.
--   * Admins (profiles.role = 'admin') see and manage everything.
--   * The public (anon) sees ONLY published articles, through the view
--     public.published_articles, and can only download PDFs of published articles.
--     Abstracts and PDFs of anything not yet published are never readable by anon.
-- =============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Settings (single row). id_email_domain must match ID_EMAIL_DOMAIN in js/config.js.
-- required_email_domain: when set (e.g. 'ajou.uz'), accounts must use that domain.
-- ---------------------------------------------------------------------------
create table if not exists public.app_settings (
  id                    int primary key default 1 check (id = 1),
  id_email_domain       text not null default 'students.ajou-journal.local',
  required_email_domain text,
  max_pdf_mb            int  not null default 20
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Departments (shown on the landing page and in the submission form)
-- ---------------------------------------------------------------------------
create table if not exists public.departments (
  id          serial primary key,
  name        text not null unique,
  description text not null default '',
  sort        int  not null default 100
);
insert into public.departments (name, description, sort) values
  ('Computer Science and Engineering', 'Software, AI, data science, networks and computer systems.', 10),
  ('Information and Communication Engineering', 'Telecommunications, signal processing, IoT and embedded systems.', 20),
  ('Mechanical Engineering', 'Design, manufacturing, energy and automotive engineering.', 30),
  ('Architecture and Civil Engineering', 'Architecture, urban planning, structures and construction.', 40),
  ('Business Administration', 'Management, finance, marketing and IT business.', 50),
  ('Logistics', 'Supply chain, transport and operations management.', 60),
  ('General Education', 'Languages, mathematics, natural and social sciences.', 70)
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------
-- Whitelist of student IDs allowed to register (managed by admins, CSV import)
-- ---------------------------------------------------------------------------
create table if not exists public.student_whitelist (
  student_id  text primary key check (student_id = upper(btrim(student_id)) and length(student_id) between 3 and 32),
  full_name   text not null default '',
  department  text not null default '',
  email       text,                                 -- optional; when set, the account must use this e-mail
  added_at    timestamptz not null default now(),
  claimed_by  uuid unique references auth.users (id) on delete set null,
  claimed_at  timestamptz
);

-- ---------------------------------------------------------------------------
-- Profiles (one per auth user, created by the sign-up trigger)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  student_id  text not null unique,
  full_name   text not null default '',
  department  text not null default '',
  role        text not null default 'student' check (role in ('student', 'admin')),
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Submissions
-- ---------------------------------------------------------------------------
create sequence if not exists public.manuscript_seq;

create table if not exists public.submissions (
  id             uuid primary key default gen_random_uuid(),
  manuscript_no  text not null unique,
  owner          uuid not null references public.profiles (id) on delete cascade,
  title          text not null check (length(btrim(title)) between 5 and 300),
  abstract       text not null check (length(btrim(abstract)) between 50 and 5000),
  keywords       text[] not null default '{}',
  authors        jsonb not null default '[]',   -- [{name, affiliation, email, corresponding}]
  department     text not null,
  article_type   text not null,
  pdf_path       text not null,
  pdf_name       text not null default 'article.pdf',
  pdf_size       bigint not null default 0,
  declarations   jsonb not null default '{}',   -- {originality, no_conflict, consent_publish, ethics}
  conflict_note  text not null default '',
  status         text not null default 'submitted'
                 check (status in ('submitted', 'under_review', 'revisions', 'accepted', 'published', 'rejected')),
  version        int  not null default 1,
  submitted_at   timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  decided_at     timestamptz,
  published_at   timestamptz
);
create index if not exists submissions_owner_idx  on public.submissions (owner);
create index if not exists submissions_status_idx on public.submissions (status);

-- Review history: status changes, editor comments, resubmissions
create table if not exists public.submission_events (
  id             bigserial primary key,
  submission_id  uuid not null references public.submissions (id) on delete cascade,
  actor          uuid references public.profiles (id) on delete set null,
  kind           text not null check (kind in ('submitted', 'resubmitted', 'status', 'comment')),
  from_status    text,
  to_status      text,
  message        text not null default '',
  to_author      boolean not null default true,   -- false = internal editor note
  version        int,
  created_at     timestamptz not null default now()
);
create index if not exists submission_events_sub_idx on public.submission_events (submission_id);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ---------------------------------------------------------------------------
-- Sign-up gate: runs inside the Auth transaction. Raising an error cancels the sign-up.
-- The website sends options.data.student_id (and full_name) with supabase.auth.signUp().
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  sid text := upper(btrim(coalesce(new.raw_user_meta_data ->> 'student_id', '')));
  w   public.student_whitelist;
  s   public.app_settings;
  id_mail text;
begin
  select * into s from public.app_settings where id = 1;
  if sid = '' then
    raise exception 'REGISTRATION_DENIED: a university student ID is required';
  end if;
  select * into w from public.student_whitelist where student_id = sid for update;
  if not found then
    raise exception 'REGISTRATION_DENIED: student ID % is not on the AJOU University in Tashkent list', sid;
  end if;
  if w.claimed_by is not null then
    raise exception 'REGISTRATION_DENIED: an account already exists for student ID %', sid;
  end if;
  -- The address the website makes from the student ID (login mode "student_id").
  id_mail := regexp_replace(lower(sid), '[^a-z0-9._-]', '_', 'g') || '@' || lower(s.id_email_domain);
  -- An e-mail on the list is binding only when accounts use university e-mail addresses.
  if w.email is not null and lower(new.email) <> lower(w.email)
     and not (s.required_email_domain is null and lower(new.email) = id_mail) then
    raise exception 'REGISTRATION_DENIED: use the university e-mail registered for this student ID';
  end if;
  if w.email is null and s.required_email_domain is not null
     and lower(new.email) not like '%@' || lower(s.required_email_domain)
     and lower(new.email) <> id_mail then
    raise exception 'REGISTRATION_DENIED: use your @% e-mail', s.required_email_domain;
  end if;

  insert into public.profiles (id, student_id, full_name, department)
  values (new.id, sid,
          coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), w.full_name),
          coalesce(nullif(w.department, ''), btrim(coalesce(new.raw_user_meta_data ->> 'department', ''))));
  update public.student_whitelist set claimed_by = new.id, claimed_at = now() where student_id = sid;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Lets the registration form show a clear message before calling Auth.
-- Returns 'ok', 'unknown' or 'taken' (no names or other data).
create or replace function public.check_student_id(p_student_id text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when w.student_id is null then 'unknown'
    when w.claimed_by is not null then 'taken'
    else 'ok' end
  from (select 1) x
  left join public.student_whitelist w on w.student_id = upper(btrim(p_student_id));
$$;

-- ---------------------------------------------------------------------------
-- Public view: published articles only, safe columns only.
-- (Owned by postgres, so it reads past RLS; anon gets SELECT on the view only.)
-- ---------------------------------------------------------------------------
create or replace view public.published_articles as
  select id, manuscript_no, title, abstract, keywords,
         (select coalesce(jsonb_agg(jsonb_build_object('name', a ->> 'name', 'affiliation', a ->> 'affiliation',
                                                        'corresponding', coalesce(a ->> 'corresponding', '') = 'true')), '[]'::jsonb)
            from jsonb_array_elements(s.authors) a) as authors,
         department, article_type, pdf_path, pdf_name, pdf_size, version, submitted_at, published_at
  from public.submissions s
  where s.status = 'published';

-- Used by the storage policy below (anon cannot read public.submissions directly).
create or replace function public.is_published_pdf(p_path text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.submissions where pdf_path = p_path and status = 'published');
$$;

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
alter table public.app_settings      enable row level security;
alter table public.departments       enable row level security;
alter table public.student_whitelist enable row level security;
alter table public.profiles          enable row level security;
alter table public.submissions       enable row level security;
alter table public.submission_events enable row level security;

drop policy if exists "settings readable" on public.app_settings;
create policy "settings readable" on public.app_settings for select to anon, authenticated using (true);

drop policy if exists "departments readable" on public.departments;
create policy "departments readable" on public.departments for select to anon, authenticated using (true);
drop policy if exists "departments admin" on public.departments;
create policy "departments admin" on public.departments for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "whitelist admin read" on public.student_whitelist;
create policy "whitelist admin read" on public.student_whitelist for select to authenticated using (public.is_admin());

drop policy if exists "profiles own or admin" on public.profiles;
create policy "profiles own or admin" on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());

drop policy if exists "submissions own or admin" on public.submissions;
create policy "submissions own or admin" on public.submissions for select to authenticated using (owner = auth.uid() or public.is_admin());

drop policy if exists "events own or admin" on public.submission_events;
create policy "events own or admin" on public.submission_events for select to authenticated using (
  public.is_admin()
  or (to_author and exists (select 1 from public.submissions s where s.id = submission_id and s.owner = auth.uid())));

-- No INSERT/UPDATE/DELETE policies on profiles, whitelist, submissions or events:
-- all writes go through the SECURITY DEFINER functions below.

revoke all on public.submissions, public.submission_events, public.student_whitelist, public.profiles from anon;
grant select on public.published_articles to anon, authenticated;
grant select on public.departments, public.app_settings to anon, authenticated;
grant select on public.submissions, public.submission_events, public.student_whitelist, public.profiles to authenticated;
grant insert, update, delete on public.departments to authenticated;
grant usage on sequence public.departments_id_seq to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: private bucket "manuscripts", PDF only, size limit.
-- Path convention: <auth user id>/<random>.pdf
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('manuscripts', 'manuscripts', false, 20 * 1024 * 1024, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "manuscripts upload own folder" on storage.objects;
create policy "manuscripts upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'manuscripts'
              and (storage.foldername(name))[1] = auth.uid()::text
              and lower(storage.extension(name)) = 'pdf'
              and exists (select 1 from public.profiles p where p.id = auth.uid()));

drop policy if exists "manuscripts read" on storage.objects;
create policy "manuscripts read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'manuscripts'
         and ((storage.foldername(name))[1] = auth.uid()::text
              or public.is_admin()
              or public.is_published_pdf(name)));

drop policy if exists "manuscripts admin delete" on storage.objects;
create policy "manuscripts admin delete" on storage.objects for delete to authenticated
  using (bucket_id = 'manuscripts' and public.is_admin());

-- ---------------------------------------------------------------------------
-- Student functions
-- ---------------------------------------------------------------------------
-- Validates the payload shared by submit_article and resubmit_article.
create or replace function public._validate_payload(p jsonb, p_uid uuid)
returns void language plpgsql stable security definer set search_path = public as $$
declare
  d jsonb := coalesce(p -> 'declarations', '{}'::jsonb);
  max_mb int;
begin
  select max_pdf_mb into max_mb from public.app_settings where id = 1;
  if length(btrim(coalesce(p ->> 'title', ''))) < 5 then raise exception 'Title is too short'; end if;
  if length(btrim(coalesce(p ->> 'abstract', ''))) < 50 then raise exception 'Abstract must be at least 50 characters'; end if;
  if jsonb_typeof(p -> 'keywords') <> 'array' or jsonb_array_length(p -> 'keywords') < 1 then raise exception 'Add at least one keyword'; end if;
  if jsonb_typeof(p -> 'authors') <> 'array' or jsonb_array_length(p -> 'authors') < 1 then raise exception 'Add at least one author'; end if;
  if exists (select 1 from jsonb_array_elements(p -> 'authors') a
             where length(btrim(coalesce(a ->> 'name', ''))) = 0 or length(btrim(coalesce(a ->> 'affiliation', ''))) = 0) then
    raise exception 'Every author needs a name and an affiliation';
  end if;
  if not exists (select 1 from public.departments where name = p ->> 'department') then raise exception 'Choose a department'; end if;
  if coalesce(p ->> 'article_type', '') not in ('Research article', 'Review article', 'Short communication', 'Case study', 'Thesis summary', 'Conference paper') then
    raise exception 'Choose an article type';
  end if;
  if not (coalesce((d ->> 'originality')::boolean, false) and coalesce((d ->> 'no_conflict')::boolean, false)
          and coalesce((d ->> 'consent_publish')::boolean, false)) then
    raise exception 'All declarations must be accepted';
  end if;
  if coalesce(p ->> 'pdf_path', '') not like p_uid::text || '/%.pdf' then raise exception 'Upload the PDF first'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'manuscripts' and o.name = p ->> 'pdf_path') then
    raise exception 'The uploaded PDF was not found';
  end if;
  if coalesce((p ->> 'pdf_size')::bigint, 0) > max_mb::bigint * 1024 * 1024 then raise exception 'PDF is larger than % MB', max_mb; end if;
end;
$$;

create or replace function public._clean_keywords(p jsonb)
returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct btrim(k)) filter (where btrim(k) <> ''), '{}')
  from jsonb_array_elements_text(coalesce(p -> 'keywords', '[]'::jsonb)) k;
$$;

create or replace function public.submit_article(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  new_id uuid;
begin
  if uid is null or not exists (select 1 from public.profiles where id = uid) then
    raise exception 'Sign in with your student account first';
  end if;
  perform public._validate_payload(p, uid);
  insert into public.submissions (manuscript_no, owner, title, abstract, keywords, authors, department, article_type,
                                  pdf_path, pdf_name, pdf_size, declarations, conflict_note)
  values ('AUT-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.manuscript_seq')::text, 4, '0'),
          uid, btrim(p ->> 'title'), btrim(p ->> 'abstract'), public._clean_keywords(p), p -> 'authors',
          p ->> 'department', p ->> 'article_type', p ->> 'pdf_path', coalesce(p ->> 'pdf_name', 'article.pdf'),
          coalesce((p ->> 'pdf_size')::bigint, 0), p -> 'declarations', coalesce(p ->> 'conflict_note', ''))
  returning id into new_id;
  insert into public.submission_events (submission_id, actor, kind, to_status, message, version)
  values (new_id, uid, 'submitted', 'submitted', coalesce(p ->> 'cover_letter', ''), 1);
  return new_id;
end;
$$;

-- Only allowed while the editor has requested revisions.
create or replace function public.resubmit_article(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  s public.submissions;
begin
  select * into s from public.submissions where id = p_id for update;
  if not found or s.owner is distinct from uid then raise exception 'Submission not found'; end if;
  if s.status <> 'revisions' then raise exception 'This submission cannot be changed now (status: %)', s.status; end if;
  perform public._validate_payload(p, uid);
  update public.submissions set
    title = btrim(p ->> 'title'), abstract = btrim(p ->> 'abstract'), keywords = public._clean_keywords(p),
    authors = p -> 'authors', department = p ->> 'department', article_type = p ->> 'article_type',
    pdf_path = p ->> 'pdf_path', pdf_name = coalesce(p ->> 'pdf_name', 'article.pdf'),
    pdf_size = coalesce((p ->> 'pdf_size')::bigint, 0), declarations = p -> 'declarations',
    conflict_note = coalesce(p ->> 'conflict_note', ''),
    status = 'submitted', version = s.version + 1, updated_at = now()
  where id = p_id;
  insert into public.submission_events (submission_id, actor, kind, from_status, to_status, message, version)
  values (p_id, uid, 'resubmitted', 'revisions', 'submitted', coalesce(p ->> 'cover_letter', ''), s.version + 1);
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin functions
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_status(p_id uuid, p_status text, p_message text default '')
returns void language plpgsql security definer set search_path = public as $$
declare
  s public.submissions;
  allowed text[];
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  select * into s from public.submissions where id = p_id for update;
  if not found then raise exception 'Submission not found'; end if;
  allowed := case s.status
    when 'submitted'    then array['under_review', 'revisions', 'accepted', 'published', 'rejected']
    when 'under_review' then array['revisions', 'accepted', 'published', 'rejected']
    when 'revisions'    then array['under_review', 'rejected']
    when 'accepted'     then array['published', 'revisions', 'rejected']
    when 'published'    then array['accepted']           -- unpublish
    when 'rejected'     then array['under_review']       -- reopen
  end;
  if not (p_status = any (allowed)) then
    raise exception 'Cannot move from % to %', s.status, p_status;
  end if;
  if p_status = 'revisions' and length(btrim(coalesce(p_message, ''))) = 0 then
    raise exception 'Write what the author must revise';
  end if;
  update public.submissions set
    status = p_status, updated_at = now(),
    decided_at = case when p_status in ('accepted', 'published', 'rejected') then now() else decided_at end,
    published_at = case when p_status = 'published' then now() when p_status = 'accepted' then null else published_at end
  where id = p_id;
  insert into public.submission_events (submission_id, actor, kind, from_status, to_status, message, version)
  values (p_id, auth.uid(), 'status', s.status, p_status, coalesce(p_message, ''), s.version);
end;
$$;

create or replace function public.admin_comment(p_id uuid, p_message text, p_to_author boolean default true)
returns void language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if length(btrim(coalesce(p_message, ''))) = 0 then raise exception 'Comment is empty'; end if;
  select version into v from public.submissions where id = p_id;
  if not found then raise exception 'Submission not found'; end if;
  insert into public.submission_events (submission_id, actor, kind, message, to_author, version)
  values (p_id, auth.uid(), 'comment', btrim(p_message), coalesce(p_to_author, true), v);
end;
$$;

-- rows: [{student_id, full_name, department, email}] — inserts new IDs, updates names of existing ones.
create or replace function public.admin_import_students(rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb; sid text; added int := 0; updated int := 0; skipped int := 0;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  for r in select * from jsonb_array_elements(rows) loop
    sid := upper(btrim(coalesce(r ->> 'student_id', '')));
    if length(sid) < 3 or length(sid) > 32 then skipped := skipped + 1; continue; end if;
    if exists (select 1 from public.student_whitelist where student_id = sid) then
      update public.student_whitelist set
        full_name  = coalesce(nullif(btrim(r ->> 'full_name'), ''), full_name),
        department = coalesce(nullif(btrim(r ->> 'department'), ''), department),
        email      = coalesce(nullif(lower(btrim(r ->> 'email')), ''), email)
      where student_id = sid;
      updated := updated + 1;
    else
      insert into public.student_whitelist (student_id, full_name, department, email)
      values (sid, coalesce(btrim(r ->> 'full_name'), ''), coalesce(btrim(r ->> 'department'), ''),
              nullif(lower(btrim(coalesce(r ->> 'email', ''))), ''));
      added := added + 1;
    end if;
  end loop;
  return jsonb_build_object('added', added, 'updated', updated, 'skipped', skipped);
end;
$$;

-- Removes an ID from the whitelist. An account that already exists keeps working
-- unless p_delete_account is true (then the auth user and their submissions are deleted).
create or replace function public.admin_remove_student(p_student_id text, p_delete_account boolean default false)
returns void language plpgsql security definer set search_path = public, auth as $$
declare uid uuid;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  select claimed_by into uid from public.student_whitelist where student_id = upper(btrim(p_student_id));
  if uid = auth.uid() then raise exception 'You cannot remove your own account'; end if;
  delete from public.student_whitelist where student_id = upper(btrim(p_student_id));
  if p_delete_account and uid is not null then
    delete from auth.users where id = uid;
  end if;
end;
$$;

create or replace function public.admin_set_role(p_student_id text, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if p_role not in ('student', 'admin') then raise exception 'Unknown role'; end if;
  update public.profiles set role = p_role where student_id = upper(btrim(p_student_id)) and id <> auth.uid();
  if not found then raise exception 'No account with that student ID (or it is your own)'; end if;
end;
$$;

-- Function permissions: nothing for anon except the ID check; students/admins call the rest.
revoke execute on all functions in schema public from public, anon;
grant execute on function public.check_student_id(text) to anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.is_published_pdf(text) to anon, authenticated;
grant execute on function public.submit_article(jsonb) to authenticated;
grant execute on function public.resubmit_article(uuid, jsonb) to authenticated;
grant execute on function public.admin_set_status(uuid, text, text) to authenticated;
grant execute on function public.admin_comment(uuid, text, boolean) to authenticated;
grant execute on function public.admin_import_students(jsonb) to authenticated;
grant execute on function public.admin_remove_student(text, boolean) to authenticated;
grant execute on function public.admin_set_role(text, text) to authenticated;
revoke execute on function public._validate_payload(jsonb, uuid) from authenticated;
revoke execute on function public.handle_new_user() from authenticated;
