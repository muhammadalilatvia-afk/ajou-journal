// ---------------------------------------------------------------------------
// Site settings. Edit this file, commit and push.
//
// Connect the site to your free Supabase project:
//   Supabase → Project Settings → API → copy "Project URL" and the "anon public" key.
// Leave both empty to run in DEMO MODE (everything is stored only in this browser).
// The anon key is meant to be public: Row-Level Security in supabase/001_schema.sql
// decides what each visitor can read or change.
// ---------------------------------------------------------------------------
export const SUPABASE_URL = "https://nkwzqguxmtyneskfynqn.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rd3pxZ3V4bXR5bmVza2Z5bnFuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0Mjg3ODAsImV4cCI6MjExMzAwNDc4MH0.94dJnFS3BcP4OyKdewe2hO-iDgJSthDK0w3BhT73CNk";

// Add ?demo to any page URL to try the site in demo mode even when Supabase is connected.
export const FORCE_DEMO = new URLSearchParams(location.search).has("demo");

// How students sign in:
//   "student_id" → student ID + password (no e-mail needed). Internally the account uses
//                  <id>@ID_EMAIL_DOMAIN, which must match app_settings.id_email_domain in the database.
//   "email"      → university e-mail + password (the student ID is still checked against the list).
//                  Set UNIVERSITY_EMAIL_DOMAIN and app_settings.required_email_domain to the same value.
export const LOGIN_MODE = "student_id";
export const ID_EMAIL_DOMAIN = "students.ajou-journal.local";
export const UNIVERSITY_EMAIL_DOMAIN = "";

// Must match the bucket limit in supabase/001_schema.sql (file_size_limit) and app_settings.max_pdf_mb.
export const MAX_PDF_MB = 20;

export const JOURNAL = {
  name: "AJOU Tashkent Student Research Journal",
  short: "AUT Student Research Journal",
  university: "AJOU University in Tashkent",
  city: "Tashkent, Uzbekistan",
  founded: 2020,
  contact: "", // e.g. "journal@your-university-domain" — shown on the About page when set
};

export const ARTICLE_TYPES = [
  "Research article", "Review article", "Short communication", "Case study", "Thesis summary", "Conference paper",
];

export const STATUS = {
  submitted:    { label: "Submitted",           color: "blue" },
  under_review: { label: "Under review",        color: "violet" },
  revisions:    { label: "Revisions requested", color: "amber" },
  accepted:     { label: "Accepted",            color: "teal" },
  published:    { label: "Published",           color: "green" },
  rejected:     { label: "Rejected",            color: "red" },
};
