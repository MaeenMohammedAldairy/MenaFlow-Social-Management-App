import { Router } from "express";
import {
  LEGAL_DOCUMENTS,
  OPERATOR,
  legalTextsComplete,
  unfilledFields,
  type LegalDocument,
  type LegalDocumentKey,
} from "@workspace/legal";

const router = Router();

/**
 * Public legal pages, as plain HTML with no client JavaScript.
 *
 * Meta App Review and both stores require a reachable privacy-policy URL, and
 * "the page is inside the app" does not satisfy that. Serving them from the API
 * avoids a second host, a second domain, and a second copy of the text: the
 * content is imported from the same module the app screens render.
 *
 * `/legal` and `/legal/privacy`, `/legal/terms`, `/legal/deletion`,
 * plus `/privacy`, `/terms` and `/data-deletion` as short aliases, because a URL
 * pasted into a store listing once should not depend on remembering a prefix.
 */

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const DOCUMENT_LABELS: Record<LegalDocumentKey, string> = {
  privacy: "سياسة الخصوصية",
  terms: "الشروط والأحكام",
  deletion: "حذف البيانات والحساب",
};

const PAGE_STYLE = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 40px 20px 72px; background: #f7f6f3; color: #1c1a17;
    font-family: system-ui, -apple-system, "Segoe UI", "Noto Naskh Arabic", sans-serif;
    line-height: 1.8;
  }
  main { max-width: 760px; margin: 0 auto; }
  header { margin-bottom: 28px; }
  .brand { font-size: 15px; font-weight: 700; letter-spacing: .02em; }
  h1 { font-size: 30px; margin: 8px 0 6px; }
  .meta { color: #6b655c; font-size: 14px; }
  nav { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0 28px; }
  nav a {
    display: inline-block; padding: 8px 14px; border-radius: 999px;
    background: #ffffff; border: 1px solid #e2ded6; color: #1c1a17;
    text-decoration: none; font-size: 14px;
  }
  nav a[aria-current="page"] { background: #1c1a17; color: #ffffff; border-color: #1c1a17; }
  section { background: #ffffff; border: 1px solid #e2ded6; border-radius: 16px; padding: 18px 20px; margin-bottom: 14px; }
  h2 { font-size: 18px; margin: 0 0 10px; }
  p { margin: 0 0 10px; font-size: 15px; color: #3a352f; }
  .summary { font-weight: 600; }
  .draft { background: #fff4e0; border: 1px solid #f0d7a8; border-radius: 12px; padding: 14px 16px; margin-bottom: 18px; font-size: 14px; }
  .draft strong { display: block; margin-bottom: 4px; }
  footer { margin-top: 32px; font-size: 13px; color: #6b655c; }
  a { color: #6b4f1d; }
  @media (prefers-color-scheme: dark) {
    body { background: #14120f; color: #f2efe9; }
    nav a, section { background: #1e1b17; border-color: #322d26; color: #f2efe9; }
    nav a[aria-current="page"] { background: #f2efe9; color: #14120f; }
    p { color: #cfc9bf; }
    .draft { background: #2b2216; border-color: #4a3a20; }
    a { color: #d9b877; }
  }
`;

function renderDocument(key: LegalDocumentKey, doc: LegalDocument): string {
  const complete = legalTextsComplete();
  const sections = doc.sections
    .map(
      (section) => `
      <section>
        <h2>${escapeHtml(section.title)}</h2>
        ${section.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n        ")}
      </section>`,
    )
    .join("");

  const nav = (Object.keys(DOCUMENT_LABELS) as LegalDocumentKey[])
    .map(
      (item) =>
        `<a href="/legal/${item}"${item === key ? ' aria-current="page"' : ""}>${escapeHtml(DOCUMENT_LABELS[item])}</a>`,
    )
    .join("\n      ");

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(doc.title)} — MenaFlow</title>
  <meta name="description" content="${escapeHtml(doc.summary)}" />
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <main>
    <header>
      <div class="brand">MenaFlow</div>
      <h1>${escapeHtml(doc.title)}</h1>
      <div class="meta">آخر تحديث: ${escapeHtml(OPERATOR.updatedOn)}</div>
    </header>
    <nav>
      ${nav}
    </nav>
    ${
      complete
        ? ""
        : `<div class="draft"><strong>مسودة غير مكتملة</strong>تنقص هذه الصفحة بيانات المشغّل: ${escapeHtml(unfilledFields().join("، "))}. النص أدناه يصف النظام فعلاً، لكنه لا يُنشر ولا يُقدَّم لمراجعة Meta قبل تعبئة هذه الحقول.</div>`
    }
    <p class="summary">${escapeHtml(doc.summary)}</p>
    ${sections}
    <footer>
      <p>${escapeHtml(doc.title)} لخدمة MenaFlow. للاستفسارات: ${escapeHtml(OPERATOR.email || "يُحدَّد بعد تعبئة بيانات المشغّل")}.</p>
    </footer>
  </main>
</body>
</html>`;
}

function sendDocument(res: import("express").Response, key: LegalDocumentKey) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  // Public and indexable on purpose: a store or Meta reviewer must be able to
  // reach it without a token, and a cached copy is fine for a day.
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("X-Robots-Tag", "index, follow");
  res.send(renderDocument(key, LEGAL_DOCUMENTS[key]));
}

// One route per line, with the handler written inline. The repository's route
// guards scan this file for route registrations with an inline handler to
// prove that every route has a handler and a deliberate access decision; a
// router built from a loop or a factory would make those guards blind.
router.get("/legal", (_req, res) => sendDocument(res, "privacy"));
router.get("/legal/privacy", (_req, res) => sendDocument(res, "privacy"));
router.get("/legal/terms", (_req, res) => sendDocument(res, "terms"));
router.get("/legal/deletion", (_req, res) => sendDocument(res, "deletion"));
router.get("/privacy", (_req, res) => sendDocument(res, "privacy"));
router.get("/terms", (_req, res) => sendDocument(res, "terms"));
router.get("/data-deletion", (_req, res) => sendDocument(res, "deletion"));

export default router;
