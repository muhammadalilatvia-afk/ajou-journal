// Tests the migration against a real PostgreSQL (PGlite, in-process) with minimal stand-ins for
// Supabase's auth and storage schemas: sign-up gate, RLS, storage policies and the review workflow.
// Run:  npm install --no-save @electric-sql/pglite  &&  node tests/database.test.mjs supabase/001_schema.sql
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const migration = readFileSync(process.argv[2], "utf8").replace(/create extension if not exists pgcrypto;/, "");
const db = new PGlite();
const stub = `
create role anon nologin; create role authenticated nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
create function storage.extension(name text) returns text language sql immutable as $$ select reverse(split_part(reverse(name), '.', 1)) $$;
grant usage on schema storage to anon, authenticated; grant select, insert, delete on storage.objects to anon, authenticated;
grant execute on all functions in schema storage to anon, authenticated;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
`;
await db.exec(stub);
await db.exec(migration);
await db.exec(migration); // re-runnable
console.log("migration ran twice OK");

let pass = 0, fail = 0;
const as = async (uid) => {
  await db.exec("reset role");
  if (uid === "postgres") return;
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid || ""]);
  await db.exec(`set role ${uid ? "authenticated" : "anon"}`);
};
const q = async (sql, params) => (await db.query(sql, params)).rows;
async function expectOk(name, fn) { try { const r = await fn(); pass++; console.log("  ok  ", name); return r; } catch (e) { fail++; console.log("  FAIL", name, "→", e.message); } }
async function expectErr(name, fn, re) {
  try { await fn(); fail++; console.log("  FAIL", name, "→ no error"); }
  catch (e) { if (re && !re.test(e.message)) { fail++; console.log("  FAIL", name, "→ wrong error:", e.message); } else { pass++; console.log("  ok  ", name, "→", e.message.slice(0, 80)); } }
}
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const signup = (sid, email) => q("insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id", [email, { student_id: sid, full_name: "Name " + sid }]).then((r) => r[0].id);

await as("postgres");
await q("insert into public.student_whitelist (student_id, full_name, department) values ('STAFF-001','Editor','Office'),('U2410023','Aziza','Computer Science and Engineering'),('U2410024','Bek','Logistics')");

console.log("Sign-up gate");
await expectErr("unknown ID refused", () => signup("X999", "x999@students.ajou-journal.local"), /not on the/);
await expectErr("missing ID refused", () => q("insert into auth.users (email, raw_user_meta_data) values ('a@b.c', '{}')"), /student ID is required/);
const staff = await expectOk("staff signs up", () => signup("staff-001", "staff-001@students.ajou-journal.local"));
const u1 = await expectOk("student 1 signs up", () => signup("U2410023", "u2410023@students.ajou-journal.local"));
const u2 = await expectOk("student 2 signs up", () => signup("U2410024", "u2410024@students.ajou-journal.local"));
await expectErr("same ID twice refused", () => signup("U2410023", "other@x.com"), /already exists/);
await expectOk("profiles created and whitelist claimed", async () => {
  eq((await q("select count(*)::int n from public.profiles"))[0].n, 3, "profiles");
  eq((await q("select count(*)::int n from public.student_whitelist where claimed_by is not null"))[0].n, 3, "claimed");
});
await q("update public.profiles set role = 'admin' where student_id = 'STAFF-001'");

await q("insert into public.student_whitelist (student_id, email) values ('MAIL-1','one@uni.uz'),('MAIL-2','two@uni.uz'),('MAIL-3','three@uni.uz')");
await expectOk("listed e-mail does not block a student-ID account", () => signup("MAIL-1", "mail-1@students.ajou-journal.local"));
await expectErr("another e-mail is refused", () => signup("MAIL-2", "other@uni.uz"), /university e-mail/);
await q("update public.app_settings set required_email_domain = 'uni.uz'");
await expectErr("e-mail mode: the listed e-mail is required", () => signup("MAIL-2", "mail-2@students.ajou-journal.local"), /university e-mail/);
await expectOk("e-mail mode: listed e-mail works", () => signup("MAIL-3", "three@uni.uz"));
await q("update public.app_settings set required_email_domain = null");
await q("delete from auth.users where email in ('mail-1@students.ajou-journal.local', 'three@uni.uz')");
await q("delete from public.student_whitelist where student_id like 'MAIL-%'");

console.log("Anonymous visitor");
await as(null);
await expectOk("anon check_student_id", async () => { eq((await q("select public.check_student_id('u2410024') s"))[0].s, "taken", "taken"); eq((await q("select public.check_student_id('ZZZ') s"))[0].s, "unknown", "unknown"); });
await expectErr("anon cannot read submissions", () => q("select * from public.submissions"), /permission denied/);
await expectErr("anon cannot read whitelist", () => q("select * from public.student_whitelist"), /permission denied/);
await expectErr("anon cannot submit", () => q("select public.submit_article('{}'::jsonb)"), /permission denied/);
await expectErr("anon cannot import IDs", () => q("select public.admin_import_students('[]'::jsonb)"), /permission denied/);
await expectErr("anon cannot upload", () => q("insert into storage.objects (bucket_id, name) values ('manuscripts', 'x/y.pdf')"), /row-level security/);

console.log("Student 1 uploads and submits");
await as(u1);
await expectErr("cannot upload into another folder", () => q("insert into storage.objects (bucket_id, name) values ('manuscripts', $1)", [`${u2}/a.pdf`]), /row-level security/);
await expectErr("cannot upload non-PDF", () => q("insert into storage.objects (bucket_id, name) values ('manuscripts', $1)", [`${u1}/a.exe`]), /row-level security/);
await expectOk("upload own PDF", () => q("insert into storage.objects (bucket_id, name, owner) values ('manuscripts', $1, $2)", [`${u1}/v1.pdf`, u1]));
const payload = (path) => ({
  title: "Detecting Phishing URLs", abstract: "A".repeat(80), keywords: ["phishing", " ml ", ""],
  authors: [{ name: "Aziza", affiliation: "CSE, AJOU University in Tashkent", email: "a@x", corresponding: true }],
  department: "Computer Science and Engineering", article_type: "Research article",
  pdf_path: path, pdf_name: "v1.pdf", pdf_size: 1000,
  declarations: { originality: true, no_conflict: true, consent_publish: true }, cover_letter: "hello",
});
await expectErr("declarations required", () => q("select public.submit_article($1)", [{ ...payload(`${u1}/v1.pdf`), declarations: { originality: true } }]), /declarations/);
await expectErr("PDF must exist", () => q("select public.submit_article($1)", [payload(`${u1}/missing.pdf`)]), /not found/);
await expectErr("cannot use someone else's PDF path", () => q("select public.submit_article($1)", [payload(`${u2}/v1.pdf`)]), /Upload the PDF/);
await expectErr("size limit", () => q("select public.submit_article($1)", [{ ...payload(`${u1}/v1.pdf`), pdf_size: 50e6 }]), /larger/);
const sid = (await expectOk("submit", () => q("select public.submit_article($1) id", [payload(`${u1}/v1.pdf`)])))[0].id;
await expectOk("student sees own submission, keywords cleaned", async () => { const r = await q("select status, manuscript_no, keywords from public.submissions"); eq(r.length, 1, "rows"); eq(r[0].status, "submitted", "status"); eq(r[0].keywords.sort(), ["ml", "phishing"], "kw"); console.log("       ", r[0].manuscript_no); });
await expectErr("student cannot update directly", async () => { const r = await q("update public.submissions set status = 'published' returning id"); if (!r.length) throw new Error("0 rows updated (blocked)"); }, /blocked|permission/);
await expectErr("student cannot change status via RPC", () => q("select public.admin_set_status($1, 'published')", [sid]), /Admins only/);
await expectErr("student cannot make self admin", () => q("update public.profiles set role = 'admin' where id = auth.uid() returning id").then((r) => { if (!r.length) throw new Error("0 rows (blocked)"); }), /blocked|permission/);
await expectErr("cannot resubmit while not in revisions", () => q("select public.resubmit_article($1, $2)", [sid, payload(`${u1}/v1.pdf`)]), /cannot be changed/);

console.log("Other student and public before approval");
await as(u2);
await expectOk("student 2 sees nothing of student 1", async () => { eq((await q("select count(*)::int n from public.submissions"))[0].n, 0, "subs"); eq((await q("select count(*)::int n from storage.objects"))[0].n, 0, "objs"); eq((await q("select count(*)::int n from public.submission_events"))[0].n, 0, "events"); });
await as(null);
await expectOk("public sees no article, no PDF", async () => { eq((await q("select count(*)::int n from public.published_articles"))[0].n, 0, "view"); eq((await q("select count(*)::int n from storage.objects"))[0].n, 0, "objs"); });

console.log("Editor review");
await as(staff);
await expectOk("admin sees all + PDF", async () => { eq((await q("select count(*)::int n from public.submissions"))[0].n, 1, "subs"); eq((await q("select count(*)::int n from storage.objects"))[0].n, 1, "objs"); });
await expectOk("under review", () => q("select public.admin_set_status($1, 'under_review')", [sid]));
await expectErr("revisions need a message", () => q("select public.admin_set_status($1, 'revisions', '')", [sid]), /revise/);
await expectErr("invalid transition", () => q("select public.admin_set_status($1, 'submitted')", [sid]), /Cannot move/);
await expectOk("request revisions", () => q("select public.admin_set_status($1, 'revisions', 'Add a baseline')", [sid]));
await expectOk("internal note", () => q("select public.admin_comment($1, 'secret note', false)", [sid]));
await as(u1);
await expectOk("student sees feedback but not internal note", async () => {
  const ev = await q("select kind, message from public.submission_events order by id");
  if (!ev.some((e) => e.message === "Add a baseline")) throw new Error("feedback missing");
  if (ev.some((e) => e.message === "secret note")) throw new Error("internal note leaked");
});
await expectOk("upload v2", () => q("insert into storage.objects (bucket_id, name, owner) values ('manuscripts', $1, $2)", [`${u1}/v2.pdf`, u1]));
await expectOk("resubmit", () => q("select public.resubmit_article($1, $2)", [sid, { ...payload(`${u1}/v2.pdf`), title: "Detecting Phishing URLs v2" }]));
await expectOk("version 2 + submitted", async () => { const r = await q("select status, version, pdf_path from public.submissions"); eq([r[0].status, r[0].version], ["submitted", 2], "v2"); });

console.log("Publish");
await as(staff);
await expectOk("approve & publish", () => q("select public.admin_set_status($1, 'published', 'Congratulations')", [sid]));
await as(null);
await expectOk("public sees article + abstract, no owner/declarations", async () => {
  const r = await q("select * from public.published_articles");
  eq(r.length, 1, "rows"); eq(r[0].title, "Detecting Phishing URLs v2", "title");
  if ("owner" in r[0] || "declarations" in r[0]) throw new Error("private columns exposed");
  if ("email" in r[0].authors[0]) throw new Error("author e-mail exposed");
});
await expectOk("public can read only the published PDF (v2, not v1)", async () => {
  const r = await q("select name from storage.objects");
  eq(r.map((x) => x.name), [`${u1}/v2.pdf`], "objects");
});
await as(staff);
await expectOk("unpublish", () => q("select public.admin_set_status($1, 'accepted', '')", [sid]));
await as(null);
await expectOk("unpublished disappears", async () => { eq((await q("select count(*)::int n from public.published_articles"))[0].n, 0, "view"); eq((await q("select count(*)::int n from storage.objects"))[0].n, 0, "objs"); });

console.log("Student list management");
await as(staff);
await expectOk("import CSV rows", async () => { const r = (await q("select public.admin_import_students($1) r", [[{ student_id: "u2510001", full_name: "New" }, { student_id: "U2410023", full_name: "Aziza R." }, { student_id: "x" }]]))[0].r; eq([r.added, r.updated, r.skipped], [1, 1, 1], "import"); });
await expectOk("make editor", () => q("select public.admin_set_role('U2410024', 'admin')"));
await expectErr("cannot change own role", () => q("select public.admin_set_role('STAFF-001', 'student')"), /own/);
await expectOk("remove ID + delete account", () => q("select public.admin_remove_student('U2410024', true)"));
await as("postgres");
await expectOk("account deleted", async () => eq((await q("select count(*)::int n from auth.users where id = $1", [u2]))[0].n, 0, "user"));
await as(null);
await expectOk("removed ID cannot register", async () => eq((await q("select public.check_student_id('U2410024') s"))[0].s, "unknown", "state"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
