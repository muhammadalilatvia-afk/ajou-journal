# AJOU Tashkent Student Research Journal

Open-source journal and article repository for **AJOU University in Tashkent**.

- **Public site**: anyone can browse and search published articles. Each article has its own page with title, authors and affiliations, department, keywords, dates, the full abstract, a citation and a **Download PDF** button. The landing page covers the journal, departments, how to submit and the editorial policy.
- **Student accounts**: only AJOU University in Tashkent students can register, using their **student ID** and a password. The database checks every sign-up against a **student ID list** that the editors manage (CSV import). Sign-ups with any other ID are refused by the database itself, not just by the web page.
- **Journal-style submission**: title, abstract, keywords, authors and co-authors with affiliations, corresponding author, department, article type, PDF upload (PDF only, max 20 MB), and declarations (originality, conflicts of interest, consent to publish, ethics).
- **Editor panel**: every submission, with the workflow **Submitted → Under review → Revisions requested → Accepted → Published**, or **Rejected**. Editors write feedback (or internal notes), request revisions, approve and publish. Students see the feedback and upload a revised version. **Nothing is public until an editor publishes it.**

Everything is free and open source: plain HTML/CSS/JavaScript on **GitHub Pages**, with **Supabase** (PostgreSQL, Auth, Storage, Row-Level Security) on its free tier. No build step.

| Page | Who uses it |
| --- | --- |
| `index.html` | Landing page: about, departments, how to submit, editorial policy, latest articles |
| `articles.html` | Browse and search, with filters by department, type and year |
| `article.html?id=…` | Article page: abstract, authors, keywords, citation, Download PDF |
| `login.html` | Student sign in / create account |
| `submit.html` | Student: my submissions, new submission, feedback, revise and resubmit |
| `admin.html` | Editors: submissions and review, student ID list (CSV import), departments |

---

## 1. Try it now (demo mode)

While `js/config.js` has no Supabase keys, the site runs in **demo mode**: all data is stored in your browser only. You can also add `?demo` to any page URL to use demo mode on the live site.

```bash
python -m http.server 8080
```

Open <http://localhost:8080>. Demo accounts:

| Role | Student ID | Password |
| --- | --- | --- |
| Editor | `STAFF-001` | `editor123` |
| Student with published articles | `U2210001` | `student123` |
| On the list, not registered yet | `U2410023`, `U2410024`, `U2410025` | choose one |

Any other student ID is refused at registration. "Reset demo data" in the yellow bar starts over.

## 2. Go live with Supabase (about 15 minutes)

You do these steps yourself, signed in to your own Supabase account.

1. Go to <https://supabase.com> → **New project** (free plan; region e.g. *Central EU (Frankfurt)*). Save the database password somewhere safe.
2. **SQL Editor → New query**: paste all of [`supabase/001_schema.sql`](supabase/001_schema.sql) and press **Run**. It creates the tables, the Row-Level Security policies, the private `manuscripts` storage bucket and the functions. It is safe to run again.
3. **Authentication → Sign In / Providers → Email**:
   - keep **Enable Email provider** and **Allow new users to sign up** on (the database decides who may register);
   - turn **Confirm email** **off** when students sign in with their student ID (the default; there is no real mailbox behind those accounts).
4. **Project Settings → API** (or **Data API**): copy the **Project URL** and the **anon public** key into [`js/config.js`](js/config.js):
   ```js
   export const SUPABASE_URL = "https://xxxx.supabase.co";
   export const SUPABASE_ANON_KEY = "eyJ...";
   ```
   The anon key is meant to be public. Never put the `service_role` key in this repository.
5. Commit and push. GitHub Pages redeploys in about a minute.

### First editor (admin)

Editors register through the same page as students, so their ID must be on the list first. Open [`supabase/bootstrap_admin.sql`](supabase/bootstrap_admin.sql), change `STAFF-001` to your own ID, and:

1. Run **PART 1** in the SQL Editor (adds your ID to the list).
2. On the website: **Student sign in → Create account** with that ID and a password.
3. Run **PART 2** (`update public.profiles set role = 'admin' where student_id = '…';`).
4. Sign out and in again: **Editor panel** appears in the menu.

More editors: **Editor panel → Student ID list → Make editor**.

### Import the student IDs

**Editor panel → Student ID list → Import student IDs (CSV)**. The file needs a `student_id` column; `full_name`, `department` and `email` are optional:

```csv
student_id,full_name,department,email
U2410023,Aziza Rakhimova,Computer Science and Engineering,
U2410024,Bekzod Alimov,Business Administration,
```

Commas, semicolons or tabs work, so an Excel "CSV (comma delimited)" or "CSV UTF-8" export is fine. A file without a header row is read as `student_id, full_name, department, email`. Importing again updates existing IDs and adds new ones. See [`sample/students-template.csv`](sample/students-template.csv). Keep real student lists out of this public repository (`private/` and `*.private.csv` are git-ignored).

Removing an ID stops new registrations with it; the editor can also delete the account and its submissions.

### Password resets

In student-ID mode there is no e-mail for "forgot password". An editor can set a new password in the Supabase SQL Editor:

```sql
update auth.users set encrypted_password = crypt('NewPassword123', gen_salt('bf'))
where email = lower('U2410023') || '@students.ajou-journal.local';
```

### Option: sign in with a university e-mail instead

If every student has an address on a university domain, set in `js/config.js`:

```js
export const LOGIN_MODE = "email";
export const UNIVERSITY_EMAIL_DOMAIN = "your-domain.uz";
```

and in the SQL Editor `update public.app_settings set required_email_domain = 'your-domain.uz';`, then turn **Confirm email** **on** in Supabase Auth. Students still enter their student ID, which must be on the list; if the list has an e-mail for that ID, the account must use exactly that e-mail. Supabase's built-in e-mail sender is rate-limited, so for many students add your own SMTP server under **Authentication → Emails → SMTP**.

## 3. Publish on GitHub Pages

The workflow [`.github/workflows/pages.yml`](.github/workflows/pages.yml) deploys the `main` branch. In the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**. The site is then at `https://<user>.github.io/<repo>/`.

## How the data is protected

All rules live in the database ([`supabase/001_schema.sql`](supabase/001_schema.sql)), so they hold even if someone calls the Supabase API directly with the public anon key:

| Who | Can read | Can change |
| --- | --- | --- |
| Anyone | `published_articles` view (published articles only, no student IDs or e-mails), departments, PDFs of published articles | nothing |
| Student | their own profile, submissions, PDFs and the feedback addressed to them | upload PDFs into their own folder; submit; resubmit only when revisions were requested |
| Editor | everything | statuses, comments, student ID list, roles, departments |

- **Registration**: a trigger on `auth.users` refuses any sign-up whose student ID is not on `student_whitelist` or already has an account.
- **Submissions**: no direct insert/update rights; students go through `submit_article` / `resubmit_article`, editors through `admin_set_status` / `admin_comment`. These functions check who is calling, validate the fields and declarations, and allow only valid status changes.
- **Files**: the `manuscripts` bucket is private, accepts only `application/pdf` up to 20 MB, and students can only write into the folder named after their own user ID. A PDF becomes downloadable by the public only while its article is published; earlier versions stay private.
- **Unpublishing**: an editor can move a published article back to *Accepted*, which removes it and its PDF from the public site at once.

## Customising

- Journal name, contact e-mail, article types and PDF size limit: [`js/config.js`](js/config.js). If you change the PDF limit, also change `file_size_limit` in the SQL and `update public.app_settings set max_pdf_mb = …`.
- Departments: **Editor panel → Departments**. Check the starting list against the university's current departments.
- Landing page and editorial policy text: [`index.html`](index.html). Colours and fonts: [`assets/site.css`](assets/site.css).

## Licence

Code: MIT ([LICENSE](LICENSE)). Published articles: CC BY 4.0 unless the PDF says otherwise, as stated in the editorial policy.

## Tests

[`tests/database.test.mjs`](tests/database.test.mjs) runs the migration in an in-process PostgreSQL (PGlite) and checks 53 rules: the sign-up gate, what anonymous visitors, students and editors can read and change, storage upload rules, the status workflow, resubmission, publishing and unpublishing.

```bash
npm install --no-save @electric-sql/pglite
node tests/database.test.mjs supabase/001_schema.sql
```
