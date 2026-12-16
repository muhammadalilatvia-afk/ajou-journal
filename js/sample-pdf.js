// Builds a small, valid one-page PDF (A4, Helvetica) — used only for demo-mode sample articles.
export function makePdf(title, authors, body) {
  const clean = (s) => String(s).replace(/[^\x20-\x7E]/g, "-").replace(/([\\()])/g, "\\$1");
  const wrap = (text, max) => {
    const out = []; let line = "";
    for (const w of String(text).split(/\s+/)) {
      if ((line + " " + w).trim().length > max) { out.push(line.trim()); line = w; } else line += " " + w;
    }
    if (line.trim()) out.push(line.trim());
    return out;
  };
  const lines = [];
  let y = 780;
  const put = (txt, size, font = "F1", gap = size + 6) => { lines.push(`BT /${font} ${size} Tf 60 ${y} Td (${clean(txt)}) Tj ET`); y -= gap; };
  wrap(title, 55).forEach((l) => put(l, 18, "F2", 24));
  y -= 4;
  put(authors, 11, "F1", 22);
  put("AJOU University in Tashkent - Student Research Journal (demo sample)", 9, "F1", 26);
  for (const para of body) {
    if (para.startsWith("#")) { y -= 6; put(para.slice(1).trim(), 12, "F2", 18); continue; }
    wrap(para, 95).forEach((l) => put(l, 10, "F1", 14));
    y -= 6;
    if (y < 80) break;
  }
  const content = lines.join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Blob([pdf], { type: "application/pdf" });
}
