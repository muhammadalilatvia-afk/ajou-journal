// Supabase backend. Reads go through Row-Level Security; writes go through SECURITY DEFINER
// SQL functions in supabase/001_schema.sql that check who is calling.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { LOGIN_MODE, ID_EMAIL_DOMAIN } from "./config.js?v=4";

export const idToEmail = (id) => `${String(id).trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_")}@${ID_EMAIL_DOMAIN}`;

export function supabaseBackend(url, key) {
  const sb = createClient(url, key, { auth: { persistSession: true, storageKey: "ajou-journal-auth" } });
  const ok = ({ data, error }) => { if (error) throw new Error(cleanError(error.message)); return data; };
  const rpc = async (fn, args) => ok(await sb.rpc(fn, args));
  const BUCKET = "manuscripts";
  let profileCache = null;

  async function session() {
    const { data } = await sb.auth.getSession();
    const user = data.session?.user;
    if (!user) return null;
    if (!profileCache || profileCache.id !== user.id) {
      const { data: p } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
      profileCache = p;
    }
    return { user, profile: profileCache };
  }

  const ARTICLE_COLS = "id,manuscript_no,title,abstract,keywords,authors,department,article_type,pdf_path,pdf_name,pdf_size,version,submitted_at,published_at";

  return {
    mode: "live",
    session,

    async checkStudentId(id) { return rpc("check_student_id", { p_student_id: id }); },

    async register({ studentId, fullName, email, password }) {
      const sid = studentId.trim().toUpperCase();
      const state = await rpc("check_student_id", { p_student_id: sid });
      if (state === "unknown") throw new Error("This student ID is not on the AJOU University in Tashkent student list. Contact the editorial office if you think this is a mistake.");
      if (state === "taken") throw new Error("An account already exists for this student ID. Use “Sign in” instead.");
      const { data, error } = await sb.auth.signUp({
        email: LOGIN_MODE === "email" ? email.trim().toLowerCase() : idToEmail(sid),
        password,
        options: { data: { student_id: sid, full_name: fullName.trim() } },
      });
      if (error) throw new Error(/database error/i.test(error.message)
        ? "Registration was refused: check your student ID (and university e-mail)." : cleanError(error.message));
      if (!data.session) {
        // E-mail confirmation is switched on in Supabase Auth settings.
        return { needsConfirmation: true };
      }
      profileCache = null;
      return { needsConfirmation: false };
    },

    async login({ login, password }) {
      const email = login.includes("@") ? login.trim().toLowerCase() : idToEmail(login.trim().toUpperCase());
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(/invalid login/i.test(error.message) ? "Wrong student ID or password" : cleanError(error.message));
      profileCache = null;
      return session();
    },

    async logout() { profileCache = null; await sb.auth.signOut(); },

    async departments() { return ok(await sb.from("departments").select("*").order("sort").order("name")); },

    async articles() {
      return ok(await sb.from("published_articles").select(ARTICLE_COLS).order("published_at", { ascending: false }));
    },
    async article(id) {
      return ok(await sb.from("published_articles").select(ARTICLE_COLS).eq("id", id).maybeSingle());
    },
    async pdfUrl(path, name) {
      const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600, { download: name || true });
      if (error) throw new Error("The PDF is not available");
      return data.signedUrl;
    },

    async uploadPdf(file, onProgress) {
      const me = await session();
      if (!me) throw new Error("Sign in first");
      const path = `${me.user.id}/${crypto.randomUUID()}.pdf`;
      const { data: s } = await sb.auth.getSession();
      await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `${url}/storage/v1/object/${BUCKET}/${path}`);
        xhr.setRequestHeader("Authorization", `Bearer ${s.session.access_token}`);
        xhr.setRequestHeader("apikey", key);
        xhr.setRequestHeader("Content-Type", "application/pdf");
        xhr.setRequestHeader("x-upsert", "false");
        xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
        xhr.onerror = () => reject(new Error("Network error during upload. Please try again."));
        xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(uploadError(xhr))));
        xhr.send(file);
      });
      return { path, name: file.name, size: file.size };
    },

    async submit(payload) { return rpc("submit_article", { p: payload }); },
    async resubmit(id, payload) { return rpc("resubmit_article", { p_id: id, p: payload }); },

    async mySubmissions() {
      const me = await session();
      if (!me) return [];
      return ok(await sb.from("submissions").select("*").eq("owner", me.user.id).order("submitted_at", { ascending: false }));
    },
    async submission(id) {
      const s = ok(await sb.from("submissions").select("*, owner_profile:profiles!submissions_owner_fkey(student_id,full_name,department)").eq("id", id).maybeSingle());
      if (!s) return null;
      s.events = ok(await sb.from("submission_events").select("*, actor_profile:profiles(full_name,role)").eq("submission_id", id).order("created_at"));
      return s;
    },

    // ---- admin ----
    async allSubmissions() {
      return ok(await sb.from("submissions")
        .select("id,manuscript_no,title,department,article_type,status,version,submitted_at,updated_at,published_at,owner_profile:profiles!submissions_owner_fkey(student_id,full_name)")
        .order("updated_at", { ascending: false }));
    },
    async setStatus(id, status, message) { return rpc("admin_set_status", { p_id: id, p_status: status, p_message: message || "" }); },
    async comment(id, message, toAuthor) { return rpc("admin_comment", { p_id: id, p_message: message, p_to_author: toAuthor }); },
    async students() {
      const [list, profiles] = await Promise.all([
        ok(await sb.from("student_whitelist").select("*").order("student_id")),
        ok(await sb.from("profiles").select("id,student_id,role,full_name")),
      ]);
      const byId = new Map(profiles.map((p) => [p.student_id, p]));
      const rows = list.map((w) => ({ ...w, account: byId.get(w.student_id) || null }));
      // accounts whose ID was later removed from the list
      for (const p of profiles) if (!list.some((w) => w.student_id === p.student_id)) rows.push({ student_id: p.student_id, full_name: p.full_name, department: "", removed: true, account: p });
      return rows;
    },
    async importStudents(rows) { return rpc("admin_import_students", { rows }); },
    async removeStudent(id, deleteAccount) { return rpc("admin_remove_student", { p_student_id: id, p_delete_account: !!deleteAccount }); },
    async setRole(id, role) { return rpc("admin_set_role", { p_student_id: id, p_role: role }); },
    async addDepartment(name, description) { return ok(await sb.from("departments").insert({ name, description })); },
    async removeDepartment(id) { return ok(await sb.from("departments").delete().eq("id", id)); },
  };
}

function cleanError(m) {
  return String(m || "Something went wrong").replace(/^REGISTRATION_DENIED:\s*/, "");
}
function uploadError(xhr) {
  try {
    const j = JSON.parse(xhr.responseText);
    const m = j.message || j.error || "";
    if (/mime|type/i.test(m)) return "Only PDF files are accepted";
    if (/size|large|exceed/i.test(m)) return "The PDF is larger than the size limit";
    if (/row-level|policy|unauthor/i.test(m)) return "You are not allowed to upload (sign in again)";
    return m || `Upload failed (${xhr.status})`;
  } catch { return `Upload failed (${xhr.status})`; }
}
