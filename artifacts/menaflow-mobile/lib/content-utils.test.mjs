import assert from "node:assert/strict";
import test from "node:test";

const {
  publishReasonLabel,
  canVerifyFacebookOutcome,
  publishChannelOutcomeReason,
} = await import("./content-utils.ts");

test("publishReasonLabel returns null for non-string reasons and passes through Arabic server messages", () => {
  assert.equal(publishReasonLabel(undefined), null);
  assert.equal(publishReasonLabel(null), null);
  assert.equal(publishReasonLabel(42), null);
  assert.equal(
    publishReasonLabel("تعذّر الاتصال بالخادم."),
    "تعذّر الاتصال بالخادم.",
  );
});

test("publishReasonLabel explains every post readiness and write-lock code in Arabic", () => {
  const cases = [
    ["INSTAGRAM_MEDIA_REQUIRED", /إنستغرام يتطلب صورة أو فيديو/],
    ["POST_TEXT_REQUIRED", /أضف نصاً/],
    ["POST_TEXT_TOO_LONG_FOR_INSTAGRAM", /2200/],
    ["INSTAGRAM_CAPTION_TOO_LONG", /2200/],
    ["POST_NOT_APPROVED", /اعتمد المنشور أولاً/],
    ["POST_CONTENT_LOCKED", /قيد النشر أو سبق نشره/],
    ["PUBLISHED_CONTENT_IMMUTABLE", /لا يمكن تعديل محتوى منشور سبق نشره/],
    ["POST_MEDIA_UNAVAILABLE", /وسيط غير محفوظ/],
    ["WHATSAPP_ORIGINAL_CONTENT_REQUIRES_REVIEW", /راجع النص والوسائط/],
  ];
  for (const [code, pattern] of cases) {
    const label = publishReasonLabel(code);
    assert.match(label, pattern, `unexpected label for ${code}: ${label}`);
    assert.doesNotMatch(label, new RegExp(code), `${code} must not leak raw`);
  }
});

test("publishReasonLabel warns about duplicate-post risk on uncertain outcomes", () => {
  for (const code of [
    "PREVIOUS_RESULT_UNCERTAIN",
    "PUBLISH_RESULT_UNCERTAIN",
    "PRODUCT_PUBLICATION_OUTCOME_UNCERTAIN",
    "FACEBOOK_RESULT_CANNOT_BE_VERIFIED",
    "META_GRAPH_NETWORK_FAILED:media_publish",
  ]) {
    const label = publishReasonLabel(code);
    assert.match(
      label,
      /تحقّق|تجنب|تكرار|مكرر/,
      `expected duplicate-risk guidance for ${code}: ${label}`,
    );
    assert.doesNotMatch(
      label,
      /^تعذّر النشر على هذه المنصة\. تحقق من اتصال الحساب/,
    );
  }
});

test("publishReasonLabel distinguishes Meta reconnect, permission, and quota actions", () => {
  assert.match(publishReasonLabel("META_ACCOUNT_NOT_CONNECTED"), /اربط حساب/);
  assert.match(
    publishReasonLabel("META_ACCESS_TOKEN_EXPIRED"),
    /انتهت صلاحية ربط حساب Meta/,
  );
  assert.match(
    publishReasonLabel(
      "META_PUBLISH_PERMISSION_MISSING:instagram_content_publish",
    ),
    /يفتقد إذن النشر المطلوب/,
  );
  assert.match(
    publishReasonLabel("META_PERMISSIONS_UNVERIFIED"),
    /لم يتم التحقق من صلاحيات/,
  );
  assert.match(
    publishReasonLabel("SUBSCRIPTION_LIMIT_REACHED:posts"),
    /حد المنشورات الشهري/,
  );
  assert.match(
    publishReasonLabel("SUBSCRIPTION_LIMIT_REACHED:aiGenerations"),
    /الحد الشهري المتاح/,
  );
});

test("publishReasonLabel explains public media URL requirements for Instagram", () => {
  assert.match(
    publishReasonLabel("PUBLIC_MEDIA_BASE_URL_REQUIRED"),
    /MENA_PUBLIC_MEDIA_BASE_URL/,
  );
  assert.match(publishReasonLabel("PUBLIC_MEDIA_URL_MUST_USE_HTTPS"), /HTTPS/);
});

test("Facebook verification is offered only for uncertain failed posts", () => {
  for (const channel of ["unknown", "publishing"]) {
    assert.equal(canVerifyFacebookOutcome("failed", channel), true);
    assert.equal(canVerifyFacebookOutcome("publishing", channel), false);
    assert.equal(canVerifyFacebookOutcome("published", channel), false);
  }
  assert.equal(canVerifyFacebookOutcome("failed", "published"), false);
});

test("uncertain outcomes never suggest a blind retry even for network errors", () => {
  for (const marker of ["unknown", "publishing"]) {
    assert.match(
      publishChannelOutcomeReason(
        "failed",
        marker,
        "facebook",
        "META_GRAPH_NETWORK_FAILED:media_creation",
      ),
      /قبل إعادة المحاولة لتجنب التكرار/,
    );
    assert.match(
      publishChannelOutcomeReason(
        "failed",
        marker,
        "instagram",
        "META_GRAPH_NETWORK_FAILED:media_creation",
      ),
      /يدويًا/,
    );
  }
  assert.match(
    publishChannelOutcomeReason(
      "failed",
      "failed",
      "facebook",
      "META_ACCOUNT_NOT_CONNECTED",
    ),
    /اربط/,
  );
});

test("explains Instagram aspect ratio rejection and temporary storage failure", () => {
  assert.match(
    publishReasonLabel("The aspect ratio is not supported."),
    /أبعاد/,
  );
  assert.match(publishReasonLabel("SUPABASE_STORAGE_READ_HTTP_503"), /مؤقت/);
});
