import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { mock } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "../../../../lib/db/src/schema/social.ts";

mock.module("@workspace/db", {
  namedExports: {
    db: {},
    menaWhatsAppMessages,
    menaWhatsAppMessageMedia,
  },
});
mock.module("./logger.ts", {
  namedExports: {
    logger: { warn() {}, info() {}, error() {}, debug() {} },
  },
});
mock.module("./whatsapp-product-extraction.ts", {
  namedExports: {
    requeueWhatsAppProductBundle: async () => 0,
  },
});

const { buildWhatsAppMessageUpsertMediaSet } =
  await import("./whatsapp-message-deletion.ts");
const { PRESERVED_MEDIA_DOWNLOAD_ERRORS } =
  await import("./whatsapp-media-expiry-policy.ts");

const dialect = new PgDialect();
const here = path.dirname(fileURLToPath(import.meta.url));

function compile(expr) {
  if (expr === null || typeof expr === "string" || typeof expr === "boolean") {
    return { sql: JSON.stringify(expr), params: [], literal: expr };
  }
  const compiled = dialect.sqlToQuery(expr);
  return {
    sql: compiled.sql.replace(/\s+/g, " ").trim(),
    params: compiled.params,
  };
}

/**
 * Small recursive SQL CASE/condition evaluator for the exact expressions
 * emitted by `PgDialect.sqlToQuery` for `buildWhatsAppMessageUpsertMediaSet`.
 * Verifies Drizzle's compiled PostgreSQL SQL (column names, parameter indices,
 * and branch precedence) without connecting to a database.
 */
function evalCompiled(expr, row) {
  const { sql, params, literal } = compile(expr);
  if ("literal" in compile(expr)) return literal;

  const parseAtom = (raw) => {
    const s = raw.trim();
    if (s === "true") return true;
    if (s === "false") return false;
    if (s === "NULL") return null;
    if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
    const colMatch = s.match(/^"mena_whatsapp_messages"\."([a-z_]+)"$/);
    if (colMatch) return row[colMatch[1]];
    const jsonParam = s.match(/^\$(\d+)::jsonb$/);
    if (jsonParam) return JSON.parse(params[Number(jsonParam[1]) - 1]);
    const paramMatch = s.match(/^\$(\d+)$/);
    if (paramMatch) return params[Number(paramMatch[1]) - 1];
    throw new Error(`Unsupported atom: ${s}`);
  };

  const splitTopLevel = (text, keyword) => {
    const parts = [];
    let depth = 0;
    let start = 0;
    const re = new RegExp(`\\b(${keyword}|CASE|END)\\b`, "g");
    let m;
    while ((m = re.exec(text)) !== null) {
      const tok = m[1];
      if (tok === "CASE") depth += 1;
      else if (tok === "END") depth -= 1;
      else if (depth === 0) {
        parts.push(text.slice(start, m.index).trim());
        start = m.index + tok.length;
      }
    }
    parts.push(text.slice(start).trim());
    return parts;
  };

  const evalCond = (raw) => {
    const s = raw.trim();
    const orParts = splitTopLevel(s, "OR");
    if (orParts.length > 1) return orParts.some(evalCond);
    const andParts = splitTopLevel(s, "AND");
    if (andParts.length > 1) return andParts.every(evalCond);
    const inMatch = s.match(/^(.+?)\s+(?:IN|in)\s+\((.+)\)$/);
    if (inMatch) {
      const lhs = evalValue(inMatch[1]);
      const rhs = inMatch[2].split(",").map((item) => parseAtom(item));
      return rhs.includes(lhs);
    }
    const eqMatch = s.match(/^(.+?)\s*=\s*(.+)$/);
    if (eqMatch) return evalValue(eqMatch[1]) === evalValue(eqMatch[2]);
    throw new Error(`Unsupported condition: ${s}`);
  };

  const evalValue = (raw) => {
    const s = raw.trim();
    if (s.startsWith("CASE ") && s.endsWith(" END")) {
      const inner = s.slice(5, -4).trim();
      const [elseHead, elseTail] = splitTopLevel(inner, "ELSE");
      assert.ok(elseTail !== undefined, `Expected ELSE in ${s}`);
      const branches = splitTopLevel(elseHead, "WHEN").slice(1);
      for (const branch of branches) {
        const [cond, result] = splitTopLevel(branch, "THEN");
        assert.ok(result !== undefined, `Expected THEN in ${branch}`);
        if (evalCond(cond)) return evalValue(result);
      }
      return evalValue(elseTail);
    }
    const orParts = splitTopLevel(s, "OR");
    if (orParts.length > 1) return orParts.some(evalValue);
    return parseAtom(s);
  };

  return evalValue(sql);
}

function applyUpsert(existing, incoming) {
  const set = buildWhatsAppMessageUpsertMediaSet(
    incoming,
    PRESERVED_MEDIA_DOWNLOAD_ERRORS,
  );
  return {
    message_status: evalCompiled(set.messageStatus, existing),
    media_available: evalCompiled(set.mediaAvailable, existing),
    media_download_status: evalCompiled(set.mediaDownloadStatus, existing),
    media_download_error: evalCompiled(set.mediaDownloadError, existing),
    source_media_payload: evalCompiled(set.sourceMediaPayload, existing),
  };
}

test("M2-1 UPSERT: deleted message is never revived to received, pending, media_available=true, or restored payload", () => {
  const replayWithMedia = {
    messageStatus: "received",
    mediaAvailable: true,
    mediaDownloadStatus: "pending",
    mediaDownloadError: null,
    sourceMediaPayload: [{ url: "https://example.invalid/replayed.jpg" }],
  };

  // Deleted message whose pending media was cleared to not_required.
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "deleted",
        media_available: false,
        media_download_status: "not_required",
        media_download_error: null,
        source_media_payload: null,
      },
      replayWithMedia,
    ),
    {
      message_status: "deleted",
      media_available: false,
      media_download_status: "not_required",
      media_download_error: null,
      source_media_payload: null,
    },
  );

  // Deleted message with already-stored media preserves stored status and stays deleted.
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "deleted",
        media_available: true,
        media_download_status: "stored",
        media_download_error: null,
        source_media_payload: null,
      },
      replayWithMedia,
    ),
    {
      message_status: "deleted",
      media_available: true,
      media_download_status: "stored",
      media_download_error: null,
      source_media_payload: null,
    },
  );

  // Legacy corrupted deleted row stuck in pending is normalized down to not_required / false.
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "deleted",
        media_available: true,
        media_download_status: "pending",
        media_download_error: "TRANSIENT",
        source_media_payload: null,
      },
      replayWithMedia,
    ),
    {
      message_status: "deleted",
      media_available: false,
      media_download_status: "not_required",
      media_download_error: null,
      source_media_payload: null,
    },
  );

  // Text-only replay on a deleted row with preserved error keeps the deleted row untouched.
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "deleted",
        media_available: false,
        media_download_status: "not_required",
        media_download_error: "UNSUPPORTED_TYPE",
        source_media_payload: null,
      },
      {
        messageStatus: "received",
        mediaAvailable: false,
        mediaDownloadStatus: "not_required",
        mediaDownloadError: null,
        sourceMediaPayload: null,
      },
    ),
    {
      message_status: "deleted",
      media_available: false,
      media_download_status: "not_required",
      media_download_error: "UNSUPPORTED_TYPE",
      source_media_payload: null,
    },
  );
});

test("M2-1 UPSERT: incoming deleted row clears pending media while preserving stored media", () => {
  const incomingDeleted = {
    messageStatus: "deleted",
    mediaAvailable: false,
    mediaDownloadStatus: "not_required",
    mediaDownloadError: null,
    sourceMediaPayload: null,
  };

  assert.deepEqual(
    applyUpsert(
      {
        message_status: "received",
        media_available: true,
        media_download_status: "pending",
        media_download_error: "TEMP",
        source_media_payload: [{ old: true }],
      },
      incomingDeleted,
    ),
    {
      message_status: "deleted",
      media_available: false,
      media_download_status: "not_required",
      media_download_error: null,
      source_media_payload: null,
    },
  );

  assert.deepEqual(
    applyUpsert(
      {
        message_status: "received",
        media_available: true,
        media_download_status: "stored",
        media_download_error: null,
        source_media_payload: null,
      },
      incomingDeleted,
    ),
    {
      message_status: "deleted",
      media_available: true,
      media_download_status: "stored",
      media_download_error: null,
      source_media_payload: null,
    },
  );
});

test("M2-1 UPSERT: non-deleted messages keep normal stored, preserved-error, pending, and not_required behavior", () => {
  const incomingPending = {
    messageStatus: "received",
    mediaAvailable: true,
    mediaDownloadStatus: "pending",
    mediaDownloadError: null,
    sourceMediaPayload: [{ url: "https://example.invalid/fresh.jpg" }],
  };

  // stored stays stored and keeps its cleared payload.
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "received",
        media_available: true,
        media_download_status: "stored",
        media_download_error: null,
        source_media_payload: null,
      },
      incomingPending,
    ),
    {
      message_status: "received",
      media_available: true,
      media_download_status: "stored",
      media_download_error: null,
      source_media_payload: null,
    },
  );

  // Preserved media failure/policy error stays preserved.
  const preservedCode = PRESERVED_MEDIA_DOWNLOAD_ERRORS[0];
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "received",
        media_available: true,
        media_download_status: "failed",
        media_download_error: preservedCode,
        source_media_payload: null,
      },
      incomingPending,
    ),
    {
      message_status: "received",
      media_available: true,
      media_download_status: "failed",
      media_download_error: preservedCode,
      source_media_payload: [{ url: "https://example.invalid/fresh.jpg" }],
    },
  );

  // not_required without preserved error becomes pending when media arrives.
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "received",
        media_available: false,
        media_download_status: "not_required",
        media_download_error: null,
        source_media_payload: null,
      },
      incomingPending,
    ),
    {
      message_status: "received",
      media_available: true,
      media_download_status: "pending",
      media_download_error: null,
      source_media_payload: [{ url: "https://example.invalid/fresh.jpg" }],
    },
  );

  // pending remains pending and refreshes payload on replay; text-only replay keeps existing payload.
  assert.deepEqual(
    applyUpsert(
      {
        message_status: "received",
        media_available: true,
        media_download_status: "pending",
        media_download_error: null,
        source_media_payload: [{ url: "https://example.invalid/old.jpg" }],
      },
      incomingPending,
    ),
    {
      message_status: "received",
      media_available: true,
      media_download_status: "pending",
      media_download_error: null,
      source_media_payload: [{ url: "https://example.invalid/fresh.jpg" }],
    },
  );

  assert.deepEqual(
    applyUpsert(
      {
        message_status: "received",
        media_available: true,
        media_download_status: "pending",
        media_download_error: null,
        source_media_payload: [{ url: "https://example.invalid/old.jpg" }],
      },
      {
        messageStatus: "received",
        mediaAvailable: false,
        mediaDownloadStatus: "not_required",
        mediaDownloadError: null,
        sourceMediaPayload: null,
      },
    ),
    {
      message_status: "received",
      media_available: true,
      media_download_status: "pending",
      media_download_error: null,
      source_media_payload: [{ url: "https://example.invalid/old.jpg" }],
    },
  );
});

test("M2-1 UPSERT: whatsapp-sync wires buildWhatsAppMessageUpsertMediaSet and gates parent album & extraction job on received status", () => {
  const src = fs.readFileSync(path.join(here, "whatsapp-sync.ts"), "utf8");
  assert.match(src, /waDelete\.buildWhatsAppMessageUpsertMediaSet\(/);
  assert.match(
    src,
    /if \(effectiveRow\.messageStatus === "deleted"\)[\s\S]*mediaAvailable: false[\s\S]*mediaDownloadStatus: "not_required"[\s\S]*sourceMediaPayload: null/,
  );
  // Both parent album linking and extraction job creation require saved.messageStatus === "received".
  const guards = src.match(/saved\.messageStatus === "received"/g) ?? [];
  assert.ok(
    guards.length >= 2,
    `expected at least 2 saved.messageStatus === "received" guards, found ${guards.length}`,
  );
});
