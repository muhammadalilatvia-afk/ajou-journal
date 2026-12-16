-- =============================================================================
-- First admin (editor) account — run in Supabase → SQL Editor, in two parts.
-- Replace STAFF-001 and the name with your own staff/student ID.
-- =============================================================================

-- PART 1: allow the ID to register (admins register through the same page as students)
insert into public.student_whitelist (student_id, full_name, department)
values ('STAFF-001', 'Journal Editor', 'Editorial Office')
on conflict (student_id) do nothing;

-- Now open the website → "Sign in" → "Create account", register with STAFF-001 and a password.

-- PART 2: make that account an admin
update public.profiles set role = 'admin' where student_id = 'STAFF-001';

-- Check:
select student_id, full_name, role from public.profiles where role = 'admin';

-- Later, more editors can be promoted from the website (Admin → Students → "Make admin"),
-- or with:  update public.profiles set role = 'admin' where student_id = 'XXXX';
