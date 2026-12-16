import { SUPABASE_URL, SUPABASE_ANON_KEY, FORCE_DEMO, JOURNAL, STATUS } from "./config.js?v=2";

let apiPromise = null;
/** Supabase backend when configured, otherwise the in-browser demo backend. */
export function getApi() {
  if (!apiPromise) {
    apiPromise = (async () => {
      if (SUPABASE_URL && SUPABASE_ANON_KEY && !FORCE_DEMO) {
        const { supabaseBackend } = await import("./supabase-backend.js?v=2");
        return supabaseBackend(SUPABASE_URL, SUPABASE_ANON_KEY);
      }
      const { demoBackend } = await import("./demo-backend.js?v=2");
      return demoBackend();
    })();
  }
  return apiPromise;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const qs = (k) => new URLSearchParams(location.search).get(k);
/** Keeps ?demo on internal links so a demo session stays in demo mode. */
export const link = (href) => (FORCE_DEMO ? href + (href.includes("?") ? "&" : "?") + "demo" : href);

export const fmtDate = (d) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "");
export const fmtDateTime = (d) => (d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
export const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
export const statusBadge = (s) => `<span class="status s-${esc(s)}">${esc(STATUS[s]?.label || s)}</span>`;
export const authorNames = (authors) => (authors || []).map((a) => a.name).join(", ");

export function toast(msg, kind = "ok") {
  let box = $("#toasts");
  if (!box) { box = document.createElement("div"); box.id = "toasts"; document.body.append(box); }
  const el = document.createElement("div");
  el.className = `toast ${kind}`; el.textContent = msg; el.setAttribute("role", "status"); box.append(el);
  setTimeout(() => el.remove(), 5000);
}

/** Header + footer shared by every page. active: "home" | "articles" | "submit" | "admin" | "login" */
export async function frame(active) {
  const api = await getApi();
  const me = await api.session().catch(() => null);
  const nav = [
    ["home", "index.html", "Home"],
    ["articles", "articles.html", "Articles"],
    ["about", "index.html#policy", "Editorial policy"],
    ["submit", "submit.html", "Submit"],
  ];
  if (me?.profile?.role === "admin") nav.push(["admin", "admin.html", "Editor panel"]);
  const header = document.createElement("header");
  header.className = "site-header";
  header.innerHTML = `
    <div class="wrap hdr">
      <a class="brand" href="${link("index.html")}">
        <img src="assets/logo.png" alt="" width="46" height="46">
        <span><b>${esc(JOURNAL.short)}</b><small>${esc(JOURNAL.university)}</small></span>
      </a>
      <button class="menu-btn" aria-label="Menu" aria-expanded="false">☰</button>
      <nav>
        ${nav.map(([k, h, t]) => `<a href="${link(h)}" class="${k === active ? "on" : ""}">${t}</a>`).join("")}
        ${me ? `<span class="who" title="${esc(me.profile?.full_name || "")}">${esc(me.profile?.student_id || "")}</span>
                <button class="linkbtn" id="logoutBtn">Sign out</button>`
             : `<a class="btn small primary" href="${link("login.html")}">Student sign in</a>`}
      </nav>
    </div>
    ${api.mode === "demo" ? `<div class="demo-bar">DEMO MODE — data is stored only in this browser. <a href="#" id="demoReset">Reset demo data</a></div>` : ""}`;
  document.body.prepend(header);
  const footer = document.createElement("footer");
  footer.className = "site-footer";
  footer.innerHTML = `<div class="wrap foot">
      <div><b>${esc(JOURNAL.name)}</b><br><span class="muted">${esc(JOURNAL.university)} · ${esc(JOURNAL.city)}</span></div>
      <div class="muted small">Open access · Articles are free to read and download.<br>
        Built with open-source software (Supabase, PostgreSQL, GitHub Pages). <a href="https://github.com/muhammadalilatvia-afk/ajou-journal">Source code</a></div>
    </div>`;
  document.body.append(footer);
  header.querySelector(".menu-btn").onclick = (e) => {
    const open = header.classList.toggle("open");
    e.currentTarget.setAttribute("aria-expanded", String(open));
  };
  header.querySelector("#logoutBtn")?.addEventListener("click", async () => { await api.logout(); location.href = link("index.html"); });
  header.querySelector("#demoReset")?.addEventListener("click", async (e) => {
    e.preventDefault();
    if (confirm("Reset all demo data in this browser?")) { await api.resetDemo(); location.reload(); }
  });
  return { api, me };
}

/** Minimal RFC 4180 CSV parser → array of rows (arrays). */
export function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === "," || ch === ";" || ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** Students CSV → [{student_id, full_name, department, email}]. Header row optional. */
export function studentsFromCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ""));
  const find = (...names) => head.findIndex((h) => names.includes(h));
  let idI = find("studentid", "id", "idnumber", "studentnumber"), nameI = find("fullname", "name", "studentname"),
    depI = find("department", "dept", "faculty", "major", "program"), mailI = find("email", "mail", "emailaddress");
  let body = rows.slice(1);
  if (idI < 0) { idI = 0; nameI = 1; depI = 2; mailI = 3; body = rows; } // no header: id, name, department, email
  return body.map((r) => ({
    student_id: (r[idI] || "").trim().toUpperCase(),
    full_name: nameI >= 0 ? (r[nameI] || "").trim() : "",
    department: depI >= 0 ? (r[depI] || "").trim() : "",
    email: mailI >= 0 ? (r[mailI] || "").trim().toLowerCase() : "",
  })).filter((s) => s.student_id);
}

export function download(name, text, type = "text/csv") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const csvCell = (v) => { const s = String(v ?? ""); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** Checks a File: PDF type, %PDF- signature and size limit. Throws a readable error. */
export async function checkPdf(file, maxMb) {
  if (!file) throw new Error("Choose the PDF of your article");
  if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== "application/pdf")) throw new Error("Only PDF files are accepted");
  if (file.size > maxMb * 1024 * 1024) throw new Error(`The PDF is ${fmtSize(file.size)}; the limit is ${maxMb} MB`);
  if (file.size < 200) throw new Error("This PDF looks empty");
  const head = new TextDecoder().decode(await file.slice(0, 5).arrayBuffer());
  if (head !== "%PDF-") throw new Error("This file is not a valid PDF");
}
