// Demo backend: same API as supabase-backend.js, stored in this browser only
// (metadata in localStorage, PDFs in IndexedDB). It applies the same rules as the
// SQL functions (student ID list, status transitions, validation) so the whole
// flow can be tried without a database.
import { ARTICLE_TYPES, MAX_PDF_MB } from "./config.js?v=2";
import { makePdf } from "./sample-pdf.js?v=2";

const KEY = "ajou-journal-demo-v1";
const SESSION = "ajou-journal-demo-session";
const DB = "ajou-journal-demo";

// ---------- IndexedDB file store ----------
function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function fileOp(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("files", mode);
    const req = fn(tx.objectStore("files"));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const putFile = (path, blob) => fileOp("readwrite", (s) => s.put(blob, path));
const getFile = (path) => fileOp("readonly", (s) => s.get(path));
const clearFiles = () => fileOp("readwrite", (s) => s.clear());

// ---------- seed data ----------
const DEPARTMENTS = [
  ["Computer Science and Engineering", "Software, AI, data science, networks and computer systems."],
  ["Information and Communication Engineering", "Telecommunications, signal processing, IoT and embedded systems."],
  ["Mechanical Engineering", "Design, manufacturing, energy and automotive engineering."],
  ["Architecture and Civil Engineering", "Architecture, urban planning, structures and construction."],
  ["Business Administration", "Management, finance, marketing and IT business."],
  ["Logistics", "Supply chain, transport and operations management."],
  ["General Education", "Languages, mathematics, natural and social sciences."],
].map(([name, description], i) => ({ id: i + 1, name, description, sort: (i + 1) * 10 }));

const SAMPLES = [
  {
    title: "Predicting Tashkent Metro Passenger Flow with Gradient-Boosted Trees",
    abstract: "Urban rail operators need reliable short-term forecasts of passenger demand to schedule trains and staff. This study builds a forecasting model for hourly entries at twelve Tashkent Metro stations using gradient-boosted decision trees trained on two years of anonymised turnstile counts, calendar features, public holidays and weather. Compared with a seasonal naive baseline, the model reduces mean absolute percentage error from 18.4% to 7.9% on a held-out test period. Feature importance analysis shows that hour of day, day type and precipitation explain most of the variation. We discuss how the model could support timetable planning and outline limitations related to special events and new line openings.",
    keywords: ["machine learning", "public transport", "demand forecasting", "Tashkent"],
    authors: [{ name: "Dilnoza Karimova", affiliation: "Department of Computer Science and Engineering, AJOU University in Tashkent", email: "", corresponding: true },
              { name: "Jasur Rakhimov", affiliation: "Department of Computer Science and Engineering, AJOU University in Tashkent", email: "", corresponding: false }],
    department: "Computer Science and Engineering", article_type: "Research article", days: 40,
  },
  {
    title: "Solar Water Heating for University Dormitories in Central Asia: A Techno-Economic Review",
    abstract: "Central Asian cities receive more than 2,800 hours of sunshine per year, yet most student dormitories still heat water with natural gas or electricity. This review summarises published field studies on flat-plate and evacuated-tube solar water heaters in continental climates and estimates payback periods for a typical 300-bed dormitory in Tashkent. Using local tariffs and equipment prices, evacuated-tube systems with gas backup reach payback in 5 to 7 years. The review identifies freezing protection, maintenance skills and upfront financing as the main barriers and proposes a pilot installation design for the AJOU campus.",
    keywords: ["renewable energy", "solar thermal", "techno-economic analysis", "campus sustainability"],
    authors: [{ name: "Sardor Tursunov", affiliation: "Department of Mechanical Engineering, AJOU University in Tashkent", email: "", corresponding: true }],
    department: "Mechanical Engineering", article_type: "Review article", days: 21,
  },
  {
    title: "Digital Payment Adoption among Small Retailers in Tashkent: Evidence from a Survey of 214 Shops",
    abstract: "Mobile and QR-code payments have grown quickly in Uzbekistan, but small neighbourhood shops adopt them unevenly. We surveyed 214 retailers in four districts of Tashkent about the payment methods they accept, transaction costs, and perceived risks. Using a technology acceptance model estimated with partial least squares, we find that perceived usefulness and customer demand are the strongest predictors of adoption, while fees and fear of tax inspection reduce intention to adopt. The results suggest that lower merchant fees and clear guidance on taxation would speed up the shift to cashless payments.",
    keywords: ["fintech", "digital payments", "technology acceptance model", "small business"],
    authors: [{ name: "Malika Yusupova", affiliation: "Department of Business Administration, AJOU University in Tashkent", email: "", corresponding: true },
              { name: "Aziz Normatov", affiliation: "Department of Business Administration, AJOU University in Tashkent", email: "", corresponding: false }],
    department: "Business Administration", article_type: "Research article", days: 7,
  },
];

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();

function freshState() {
  const editor = { id: uid(), student_id: "STAFF-001", password: "editor123", full_name: "Journal Editor", department: "Editorial Office", role: "admin", created_at: ago(60) };
  const author = { id: uid(), student_id: "U2210001", password: "student123", full_name: "Dilnoza Karimova", department: "Computer Science and Engineering", role: "student", created_at: ago(50) };
  const whitelist = [
    { student_id: "STAFF-001", full_name: "Journal Editor", department: "Editorial Office", email: null, claimed_by: editor.id },
    { student_id: "U2210001", full_name: "Dilnoza Karimova", department: "Computer Science and Engineering", email: null, claimed_by: author.id },
    { student_id: "U2410023", full_name: "Test Student One", department: "Computer Science and Engineering", email: null, claimed_by: null },
    { student_id: "U2410024", full_name: "Test Student Two", department: "Business Administration", email: null, claimed_by: null },
    { student_id: "U2410025", full_name: "Test Student Three", department: "Mechanical Engineering", email: null, claimed_by: null },
  ].map((w) => ({ ...w, added_at: ago(60), claimed_at: w.claimed_by ? ago(50) : null }));
  const st = { seq: 0, users: [editor, author], whitelist, departments: DEPARTMENTS, submissions: [], events: [], eventSeq: 0 };
  for (const s of SAMPLES) {
    const id = uid();
    st.seq++;
    st.submissions.push({
      id, manuscript_no: `AUT-2026-${String(st.seq).padStart(4, "0")}`, owner: author.id,
      title: s.title, abstract: s.abstract, keywords: s.keywords, authors: s.authors, department: s.department,
      article_type: s.article_type, pdf_path: `${author.id}/${id}.pdf`, pdf_name: "article.pdf", pdf_size: 2400,
      declarations: { originality: true, no_conflict: true, consent_publish: true }, conflict_note: "",
      status: "published", version: 1, submitted_at: ago(s.days + 30), updated_at: ago(s.days), decided_at: ago(s.days), published_at: ago(s.days),
      _sample: s,
    });
    st.events.push({ id: ++st.eventSeq, submission_id: id, actor: author.id, kind: "submitted", to_status: "submitted", message: "", to_author: true, version: 1, created_at: ago(s.days + 30) });
    st.events.push({ id: ++st.eventSeq, submission_id: id, actor: editor.id, kind: "status", from_status: "submitted", to_status: "published", message: "Accepted after review.", to_author: true, version: 1, created_at: ago(s.days) });
  }
  return st;
}

async function seedFiles(st) {
  for (const s of st.submissions.filter((x) => x._sample)) {
    const blob = makePdf(s.title, s.authors.map((a) => a.name).join(", "), [
      "#Abstract", s.abstract, "#Keywords", s.keywords.join(", "),
      "#Note", "This is a sample article generated for the demo mode of the journal website. In the live site this file is the full article PDF uploaded by the student.",
    ]);
    s.pdf_size = blob.size;
    delete s._sample;
    await putFile(s.pdf_path, blob);
  }
}

export async function demoBackend() {
  let st = JSON.parse(localStorage.getItem(KEY) || "null");
  if (!st) { st = freshState(); await seedFiles(st); save(); }
  function save() { localStorage.setItem(KEY, JSON.stringify(st)); }
  const reload = () => { st = JSON.parse(localStorage.getItem(KEY) || "null") || st; };
  const me = () => { const id = localStorage.getItem(SESSION); return st.users.find((u) => u.id === id) || null; };
  const profileOf = (u) => (u ? { id: u.id, student_id: u.student_id, full_name: u.full_name, department: u.department, role: u.role } : null);
  const isAdmin = () => me()?.role === "admin";
  const needAdmin = () => { if (!isAdmin()) throw new Error("Admins only"); };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const publicView = (s) => ({
    id: s.id, manuscript_no: s.manuscript_no, title: s.title, abstract: s.abstract, keywords: s.keywords,
    authors: s.authors.map((a) => ({ name: a.name, affiliation: a.affiliation, corresponding: !!a.corresponding })),
    department: s.department, article_type: s.article_type, pdf_path: s.pdf_path, pdf_name: s.pdf_name, pdf_size: s.pdf_size,
    version: s.version, submitted_at: s.submitted_at, published_at: s.published_at,
  });
  const event = (e) => st.events.push({ id: ++st.eventSeq, to_author: true, created_at: new Date().toISOString(), ...e });

  function validate(p, u) {
    const d = p.declarations || {};
    if ((p.title || "").trim().length < 5) throw new Error("Title is too short");
    if ((p.abstract || "").trim().length < 50) throw new Error("Abstract must be at least 50 characters");
    if (!Array.isArray(p.keywords) || !p.keywords.length) throw new Error("Add at least one keyword");
    if (!Array.isArray(p.authors) || !p.authors.length) throw new Error("Add at least one author");
    if (p.authors.some((a) => !(a.name || "").trim() || !(a.affiliation || "").trim())) throw new Error("Every author needs a name and an affiliation");
    if (!st.departments.some((x) => x.name === p.department)) throw new Error("Choose a department");
    if (!ARTICLE_TYPES.includes(p.article_type)) throw new Error("Choose an article type");
    if (!(d.originality && d.no_conflict && d.consent_publish)) throw new Error("All declarations must be accepted");
    if (!String(p.pdf_path || "").startsWith(u.id + "/")) throw new Error("Upload the PDF first");
    if ((p.pdf_size || 0) > MAX_PDF_MB * 1048576) throw new Error(`PDF is larger than ${MAX_PDF_MB} MB`);
  }
  const fields = (p) => ({
    title: p.title.trim(), abstract: p.abstract.trim(), keywords: [...new Set(p.keywords.map((k) => k.trim()).filter(Boolean))],
    authors: p.authors, department: p.department, article_type: p.article_type, pdf_path: p.pdf_path,
    pdf_name: p.pdf_name || "article.pdf", pdf_size: p.pdf_size || 0, declarations: p.declarations, conflict_note: p.conflict_note || "",
  });
  const TRANSITIONS = {
    submitted: ["under_review", "revisions", "accepted", "published", "rejected"],
    under_review: ["revisions", "accepted", "published", "rejected"],
    revisions: ["under_review", "rejected"],
    accepted: ["published", "revisions", "rejected"],
    published: ["accepted"],
    rejected: ["under_review"],
  };

  const api = {
    mode: "demo",
    async resetDemo() { localStorage.removeItem(KEY); localStorage.removeItem(SESSION); await clearFiles(); },

    async session() { const u = me(); return u ? { user: { id: u.id }, profile: profileOf(u) } : null; },

    async checkStudentId(id) {
      reload();
      const w = st.whitelist.find((x) => x.student_id === id.trim().toUpperCase());
      return !w ? "unknown" : w.claimed_by ? "taken" : "ok";
    },
    async register({ studentId, fullName, password }) {
      reload();
      const sid = studentId.trim().toUpperCase();
      const w = st.whitelist.find((x) => x.student_id === sid);
      if (!w) throw new Error("This student ID is not on the AJOU University in Tashkent student list. Contact the editorial office if you think this is a mistake.");
      if (w.claimed_by) throw new Error("An account already exists for this student ID. Use “Sign in” instead.");
      if (!password || password.length < 6) throw new Error("Password should be at least 6 characters");
      const u = { id: uid(), student_id: sid, password, full_name: fullName.trim() || w.full_name, department: w.department, role: "student", created_at: new Date().toISOString() };
      st.users.push(u); w.claimed_by = u.id; w.claimed_at = u.created_at; save();
      localStorage.setItem(SESSION, u.id);
      return { needsConfirmation: false };
    },
    async login({ login, password }) {
      reload();
      const u = st.users.find((x) => x.student_id === login.trim().toUpperCase());
      if (!u || u.password !== password) throw new Error("Wrong student ID or password");
      localStorage.setItem(SESSION, u.id);
      return api.session();
    },
    async logout() { localStorage.removeItem(SESSION); },

    async departments() { reload(); return clone(st.departments).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)); },
    async articles() {
      reload();
      return st.submissions.filter((s) => s.status === "published").map(publicView).sort((a, b) => b.published_at.localeCompare(a.published_at));
    },
    async article(id) { reload(); const s = st.submissions.find((x) => x.id === id && x.status === "published"); return s ? publicView(s) : null; },
    async pdfUrl(path) {
      reload();
      const u = me();
      const s = st.submissions.find((x) => x.pdf_path === path);
      const allowed = s?.status === "published" || (u && (u.role === "admin" || path.startsWith(u.id + "/")));
      if (!allowed) throw new Error("The PDF is not available");
      const blob = await getFile(path);
      if (!blob) throw new Error("The PDF is not available");
      return URL.createObjectURL(blob);
    },

    async uploadPdf(file, onProgress) {
      const u = me();
      if (!u) throw new Error("Sign in first");
      if (file.size > MAX_PDF_MB * 1048576) throw new Error("The PDF is larger than the size limit");
      const path = `${u.id}/${uid()}.pdf`;
      onProgress?.(0.5);
      await putFile(path, file);
      onProgress?.(1);
      return { path, name: file.name, size: file.size };
    },
    async submit(p) {
      const u = me();
      if (!u) throw new Error("Sign in with your student account first");
      validate(p, u);
      if (!(await getFile(p.pdf_path))) throw new Error("The uploaded PDF was not found");
      const now = new Date().toISOString();
      const s = { id: uid(), manuscript_no: `AUT-${now.slice(0, 4)}-${String(++st.seq).padStart(4, "0")}`, owner: u.id, ...fields(p),
        status: "submitted", version: 1, submitted_at: now, updated_at: now, decided_at: null, published_at: null };
      st.submissions.push(s);
      event({ submission_id: s.id, actor: u.id, kind: "submitted", to_status: "submitted", message: p.cover_letter || "", version: 1 });
      save();
      return s.id;
    },
    async resubmit(id, p) {
      const u = me();
      const s = st.submissions.find((x) => x.id === id);
      if (!s || !u || s.owner !== u.id) throw new Error("Submission not found");
      if (s.status !== "revisions") throw new Error(`This submission cannot be changed now (status: ${s.status})`);
      validate(p, u);
      Object.assign(s, fields(p), { status: "submitted", version: s.version + 1, updated_at: new Date().toISOString() });
      event({ submission_id: id, actor: u.id, kind: "resubmitted", from_status: "revisions", to_status: "submitted", message: p.cover_letter || "", version: s.version });
      save();
    },
    async mySubmissions() {
      const u = me();
      if (!u) return [];
      return clone(st.submissions.filter((s) => s.owner === u.id)).sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
    },
    async submission(id) {
      const u = me();
      const s = st.submissions.find((x) => x.id === id);
      if (!s || !u || (s.owner !== u.id && u.role !== "admin")) return null;
      const owner = st.users.find((x) => x.id === s.owner);
      const out = clone(s);
      out.owner_profile = { student_id: owner?.student_id, full_name: owner?.full_name, department: owner?.department };
      out.events = clone(st.events.filter((e) => e.submission_id === id && (u.role === "admin" || e.to_author)))
        .map((e) => { const a = st.users.find((x) => x.id === e.actor); return { ...e, actor_profile: a && (u.role === "admin" || a.id === u.id) ? { full_name: a.full_name, role: a.role } : null }; });
      return out;
    },

    // ---- admin ----
    async allSubmissions() {
      needAdmin();
      return clone(st.submissions).map((s) => {
        const o = st.users.find((x) => x.id === s.owner);
        return { ...s, owner_profile: { student_id: o?.student_id, full_name: o?.full_name } };
      }).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },
    async setStatus(id, status, message = "") {
      needAdmin();
      const s = st.submissions.find((x) => x.id === id);
      if (!s) throw new Error("Submission not found");
      if (!TRANSITIONS[s.status].includes(status)) throw new Error(`Cannot move from ${s.status} to ${status}`);
      if (status === "revisions" && !message.trim()) throw new Error("Write what the author must revise");
      const from = s.status, now = new Date().toISOString();
      s.status = status; s.updated_at = now;
      if (["accepted", "published", "rejected"].includes(status)) s.decided_at = now;
      if (status === "published") s.published_at = now;
      if (status === "accepted") s.published_at = null;
      event({ submission_id: id, actor: me().id, kind: "status", from_status: from, to_status: status, message, version: s.version });
      save();
    },
    async comment(id, message, toAuthor = true) {
      needAdmin();
      const s = st.submissions.find((x) => x.id === id);
      if (!s) throw new Error("Submission not found");
      if (!message.trim()) throw new Error("Comment is empty");
      event({ submission_id: id, actor: me().id, kind: "comment", message: message.trim(), to_author: !!toAuthor, version: s.version });
      save();
    },
    async students() {
      needAdmin();
      const rows = st.whitelist.map((w) => {
        const a = st.users.find((u) => u.id === w.claimed_by);
        return { ...w, account: a ? profileOf(a) : null };
      });
      for (const u of st.users) if (!st.whitelist.some((w) => w.student_id === u.student_id)) rows.push({ student_id: u.student_id, full_name: u.full_name, department: "", removed: true, account: profileOf(u) });
      return clone(rows).sort((a, b) => a.student_id.localeCompare(b.student_id));
    },
    async importStudents(rows) {
      needAdmin();
      let added = 0, updated = 0, skipped = 0;
      for (const r of rows) {
        const sid = String(r.student_id || "").trim().toUpperCase();
        if (sid.length < 3 || sid.length > 32) { skipped++; continue; }
        const w = st.whitelist.find((x) => x.student_id === sid);
        if (w) { w.full_name = r.full_name || w.full_name; w.department = r.department || w.department; w.email = r.email || w.email; updated++; }
        else { st.whitelist.push({ student_id: sid, full_name: r.full_name || "", department: r.department || "", email: r.email || null, added_at: new Date().toISOString(), claimed_by: null, claimed_at: null }); added++; }
      }
      save();
      return { added, updated, skipped };
    },
    async removeStudent(id, deleteAccount) {
      needAdmin();
      const sid = id.trim().toUpperCase();
      const w = st.whitelist.find((x) => x.student_id === sid);
      const uidToDelete = w?.claimed_by || st.users.find((u) => u.student_id === sid)?.id;
      if (uidToDelete === me().id) throw new Error("You cannot remove your own account");
      st.whitelist = st.whitelist.filter((x) => x.student_id !== sid);
      if (deleteAccount && uidToDelete) {
        st.users = st.users.filter((u) => u.id !== uidToDelete);
        const gone = new Set(st.submissions.filter((s) => s.owner === uidToDelete).map((s) => s.id));
        st.submissions = st.submissions.filter((s) => !gone.has(s.id));
        st.events = st.events.filter((e) => !gone.has(e.submission_id));
      }
      save();
    },
    async setRole(id, role) {
      needAdmin();
      const u = st.users.find((x) => x.student_id === id.trim().toUpperCase() && x.id !== me().id);
      if (!u) throw new Error("No account with that student ID (or it is your own)");
      u.role = role; save();
    },
    async addDepartment(name, description) {
      needAdmin();
      if (st.departments.some((d) => d.name === name)) throw new Error("That department already exists");
      st.departments.push({ id: Math.max(0, ...st.departments.map((d) => d.id)) + 1, name, description: description || "", sort: 100 });
      save();
    },
    async removeDepartment(id) { needAdmin(); st.departments = st.departments.filter((d) => d.id !== id); save(); },
  };
  // Every call starts from the latest saved state (other tabs may have changed it).
  for (const [k, fn] of Object.entries(api)) if (typeof fn === "function") api[k] = (...args) => { reload(); return fn.apply(api, args); };
  return api;
}
