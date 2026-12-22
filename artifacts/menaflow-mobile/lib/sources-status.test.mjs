import assert from "node:assert/strict";
import test from "node:test";
import {
  attentionSourceCount,
  whatsAppSessionState,
  connectedSourceCount,
  formatInstagramHandle,
  isSourceConnected,
  joinArabicNames,
  metaReauthorizationReason,
  socialSetupStatusCopy,
  sourceDetail,
  sourceDetailWritingDirection,
  sourceStatus,
  summarizeSourceConnections,
} from "./sources-status.ts";

const LOADED = { isLoading: false };
const LOADING = { isLoading: true };

const READY_META = {
  facebook: { authorizationStatus: "ready", accountName: "متجر منى" },
  instagram: { authorizationStatus: "ready", accountName: "mona.store" },
};
const CONNECTED_WHATSAPP = {
  whatsapp: { connectionState: "connected", accountName: "+966561234567" },
};

test("the two platform families report readiness differently", () => {
  // Meta speaks in authorizationStatus, the WhatsApp provider in connectionState.
  // Reading the wrong field is a card that says "متصل" for a dead session.
  assert.equal(isSourceConnected(READY_META, "facebook"), true);
  assert.equal(isSourceConnected(READY_META, "instagram"), true);
  assert.equal(isSourceConnected(READY_META, "whatsapp"), false);
  assert.equal(isSourceConnected(CONNECTED_WHATSAPP, "whatsapp"), true);
  assert.equal(isSourceConnected(CONNECTED_WHATSAPP, "facebook"), false);
  assert.equal(isSourceConnected(null, "whatsapp"), false);
  assert.equal(isSourceConnected(undefined, "facebook"), false);
});

test("while the connections are unknown no card claims a state", () => {
  for (const key of ["facebook", "instagram", "whatsapp"]) {
    assert.equal(sourceStatus(READY_META, key, LOADING), "جارٍ التحقق…");
    assert.equal(sourceDetail(READY_META, key, LOADING), null);
  }
});

test("a source that was never linked reads as not linked", () => {
  assert.equal(sourceStatus({}, "whatsapp", LOADED), "غير مربوط");
  assert.equal(sourceStatus({}, "facebook", LOADED), "غير مربوط");
  assert.equal(sourceDetail({}, "whatsapp", LOADED), null);
});

test("WhatsApp is described only by functional state, never internal mechanism", () => {
  const cases = [
    ["connected", "متصل", "واتساب يعمل بشكل طبيعي · \u2068+966561234567\u2069"],
    ["connecting", "جارٍ التحقق…", "يتم التحقق من الاتصال تلقائيًا."],
    ["unavailable", "جارٍ الإصلاح", "نعمل على إصلاح اتصال واتساب تلقائيًا."],
    ["failed", "جارٍ الإصلاح", "نعمل على إصلاح اتصال واتساب تلقائيًا."],
    ["missing", "جارٍ الإصلاح", "نعمل على إصلاح اتصال واتساب تلقائيًا."],
    // Deliberately unlinked stays "غير مربوط" — no repair can happen without
    // the merchant re-linking. (Phase 1, 2026-12-21.)
    ["disconnected", "غير مربوط", null],
  ];
  for (const [connectionState, status, detail] of cases) {
    const connections = {
      whatsapp: { connectionState, accountName: "+966561234567" },
    };
    assert.equal(
      sourceStatus(connections, "whatsapp", LOADED),
      status,
      connectionState,
    );
    assert.equal(
      sourceDetail(connections, "whatsapp", LOADED),
      detail,
      connectionState,
    );
    assert.equal(
      isSourceConnected(connections, "whatsapp"),
      connectionState === "connected",
    );
    for (const term of [
      "Evolution",
      "Instance",
      "مثيل",
      "Webhook",
      "ويب هوك",
    ]) {
      // A null detail (e.g. deliberately unlinked) has no copy to police.
      if (detail === null) continue;
      assert.equal(
        detail.includes(term),
        false,
        `${detail} must not contain ${term}`,
      );
    }
  }
  assert.equal(
    sourceDetail(
      { whatsapp: { connectionState: "connected" } },
      "whatsapp",
      LOADED,
    ),
    "واتساب يعمل بشكل طبيعي",
  );
  // Silence verdict: provider still says connected, but nothing has been
  // processed for hours and the automatic repair could not revive it.
  const silent = {
    whatsapp: {
      connectionState: "connected",
      accountName: "+966561234567",
      needsReauth: true,
      silentSince: "2026-12-22T16:16:00.000Z",
    },
  };
  assert.equal(isSourceConnected(silent, "whatsapp"), false);
  assert.equal(sourceStatus(silent, "whatsapp", LOADED), "يحتاج إعادة ربط");
  assert.match(sourceDetail(silent, "whatsapp", LOADED), /أعد ربط واتساب/);
  assert.equal(attentionSourceCount(silent), 1);
  assert.equal(
    sourceDetail(
      {
        whatsapp: {
          connectionState: "connected",
          accountName: "متجر",
          phoneNumber: "+967771234567",
        },
      },
      "whatsapp",
      LOADED,
    ),
    "واتساب يعمل بشكل طبيعي · \u2068+967771234567\u2069",
  );
});

test("a Meta connection needing re-authorisation says why", () => {
  const cases = [
    ["token_expired", "انتهت صلاحية رمز Meta."],
    ["token_invalid", "رمز Meta غير صالح أو مرفوض."],
    ["permissions_changed", "صلاحيات Meta تحتاج إلى تحقق."],
    [null, "صلاحيات Meta تحتاج إلى تحقق."],
  ];
  for (const [authorizationReason, expected] of cases) {
    const connections = {
      instagram: {
        authorizationStatus: "needs_reauthorization",
        authorizationReason,
        accountName: "mona.store",
      },
    };
    assert.equal(
      metaReauthorizationReason(connections, "instagram"),
      expected,
      String(authorizationReason),
    );
    assert.equal(
      sourceStatus(connections, "instagram", LOADED),
      "يحتاج إعادة تفويض",
    );
    assert.equal(sourceDetail(connections, "instagram", LOADED), expected);
  }
});

test("a connected Meta account shows its identity, per platform", () => {
  assert.equal(sourceDetail(READY_META, "facebook", LOADED), "صفحة: متجر منى");
  assert.equal(sourceDetail(READY_META, "instagram", LOADED), "@mona.store");
});

test("a missing account name never prints null or a dangling prefix to a merchant", () => {
  const connections = {
    facebook: { authorizationStatus: "ready", accountName: null },
    instagram: { authorizationStatus: "ready", accountName: "  " },
    whatsapp: { connectionState: "connected", accountName: undefined },
  };
  assert.equal(sourceDetail(connections, "facebook", LOADED), null);
  assert.equal(sourceDetail(connections, "instagram", LOADED), null);
  assert.equal(
    sourceDetail(connections, "whatsapp", LOADED),
    "واتساب يعمل بشكل طبيعي",
  );
  assert.equal(formatInstagramHandle("@t3ch.stor3"), "@t3ch.stor3");
  assert.equal(formatInstagramHandle(" t3ch.stor3 "), "@t3ch.stor3");
  assert.equal(formatInstagramHandle(""), null);
});

test("an Instagram handle renders LTR while mixed Arabic details stay RTL", () => {
  // Inside an RTL run "@t3ch.stor3" displays as "t3ch.stor3@"; an LTR base
  // direction with right alignment is what keeps the leading "@" in place.
  const handle = sourceDetail(READY_META, "instagram", LOADED);
  assert.equal(handle, "@mona.store");
  assert.equal(sourceDetailWritingDirection(handle), "ltr");
  assert.equal(
    sourceDetailWritingDirection(sourceDetail(READY_META, "facebook", LOADED)),
    "rtl",
  );
  assert.equal(
    sourceDetailWritingDirection(
      sourceDetail(CONNECTED_WHATSAPP, "whatsapp", LOADED),
    ),
    "rtl",
  );
  assert.equal(sourceDetailWritingDirection(null), "rtl");
});

test("connection summary counts ready accounts and saved accounts needing attention", () => {
  assert.deepEqual(summarizeSourceConnections(undefined), {
    connectedCount: 0,
    connectedNames: [],
    attentionCount: 0,
    hasConnected: false,
  });
  assert.deepEqual(
    summarizeSourceConnections({
      ...READY_META,
      whatsapp: { connectionState: "disconnected" },
    }),
    {
      connectedCount: 2,
      connectedNames: ["فيسبوك", "إنستغرام"],
      attentionCount: 1,
      hasConnected: true,
    },
  );
  // Pairing in progress is neither ready nor a fault to warn about.
  assert.deepEqual(
    summarizeSourceConnections({
      facebook: { authorizationStatus: "needs_reauthorization" },
      whatsapp: { connectionState: "connecting" },
    }),
    {
      connectedCount: 0,
      connectedNames: [],
      attentionCount: 1,
      hasConnected: false,
    },
  );
  assert.deepEqual(
    summarizeSourceConnections({ ...READY_META, ...CONNECTED_WHATSAPP }),
    {
      connectedCount: 3,
      connectedNames: ["فيسبوك", "إنستغرام", "واتساب"],
      attentionCount: 0,
      hasConnected: true,
    },
  );
});

test("setup status copy explains how to proceed in each state", () => {
  const allReady = summarizeSourceConnections({
    ...READY_META,
    ...CONNECTED_WHATSAPP,
  });
  assert.equal(
    joinArabicNames(allReady.connectedNames),
    "فيسبوك، إنستغرام وواتساب",
  );
  assert.deepEqual(
    socialSetupStatusCopy(allReady, { isLoading: false, isError: false }),
    { tone: "ready", text: "تم ربط فيسبوك، إنستغرام وواتساب — جاهز للمتابعة." },
  );
  assert.deepEqual(
    socialSetupStatusCopy(allReady, { isLoading: true, isError: false }),
    { tone: "loading", text: "جارٍ التحقق من الحسابات…" },
  );
  assert.equal(
    socialSetupStatusCopy(allReady, { isLoading: false, isError: true }).tone,
    "error",
  );
  const oneReadyOneBroken = summarizeSourceConnections({
    whatsapp: { connectionState: "connected" },
    instagram: { authorizationStatus: "needs_reauthorization" },
  });
  assert.deepEqual(
    socialSetupStatusCopy(oneReadyOneBroken, {
      isLoading: false,
      isError: false,
    }),
    {
      tone: "ready",
      text: "تم ربط واتساب — جاهز للمتابعة، وحساب آخر يحتاج إلى انتباهك.",
    },
  );
  const onlyBroken = summarizeSourceConnections({
    instagram: { authorizationStatus: "needs_reauthorization" },
  });
  assert.equal(
    socialSetupStatusCopy(onlyBroken, { isLoading: false, isError: false })
      .tone,
    "attention",
  );
  assert.deepEqual(
    socialSetupStatusCopy(summarizeSourceConnections({}), {
      isLoading: false,
      isError: false,
    }),
    {
      tone: "empty",
      text: "اربط حسابًا واحدًا لتفعيل «متابعة»، أو اختر «إكمال لاحقًا» للعودة إلى لوحة التحكم.",
    },
  );
});

test("only a saved-but-broken source counts as needing attention", () => {
  // A merchant who has not started with WhatsApp has nothing to fix; counting the
  // absent connection would pin a permanent warning on their header.
  assert.equal(attentionSourceCount({}), 0);
  assert.equal(attentionSourceCount(CONNECTED_WHATSAPP), 0);
  assert.equal(
    attentionSourceCount({ whatsapp: { connectionState: "failed" } }),
    1,
  );
  assert.equal(
    attentionSourceCount({ whatsapp: { connectionState: "missing" } }),
    1,
  );
  assert.equal(connectedSourceCount(CONNECTED_WHATSAPP), 1);
  assert.equal(
    connectedSourceCount({ whatsapp: { connectionState: "failed" } }),
    0,
  );
});

test("WhatsApp sheet ignores stale session claims during checks and transport failures", () => {
  assert.equal(whatsAppSessionState("connected", true, true), "checking");
  assert.equal(whatsAppSessionState("connected", false, true), "unknown");
  assert.equal(whatsAppSessionState("disconnected", false, true), "unknown");
  assert.equal(whatsAppSessionState("connecting", false, false), "connecting");
  assert.equal(whatsAppSessionState("disconnected", false, false), "inactive");
  assert.equal(whatsAppSessionState("connected", false, false), "connected");
});
