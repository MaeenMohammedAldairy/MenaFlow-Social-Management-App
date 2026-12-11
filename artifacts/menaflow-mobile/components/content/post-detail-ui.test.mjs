import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(
  new URL("./PostDetailScreen.tsx", import.meta.url),
  "utf8",
);
const helpers = readFileSync(
  new URL("../../lib/post-detail-helpers.ts", import.meta.url),
  "utf8",
);
const detailStyles = readFileSync(
  new URL("./content-styles.ts", import.meta.url),
  "utf8",
);

test("post detail makes approval wording depend on automatic publishing", () => {
  assert.match(
    screen,
    /autoPublishSettings\.enabled\s*\? "اعتماد للنشر التلقائي"\s*: "اعتماد المنشور"/,
  );
  assert.match(screen, /النشر التلقائي متوقف/);
});

test("post media uses a product-style main stage and selectable horizontal thumbnails", () => {
  assert.match(screen, /styles\.detailsMediaStage/);
  assert.match(screen, /<ScrollView\s+horizontal/);
  assert.match(screen, /accessibilityState=\{\{ selected: active \}\}/);
  assert.match(screen, /styles\.detailsMediaThumbRow/);
  assert.match(detailStyles, /detailsMediaStage:\s*\{[^}]*height:\s*240/);
  assert.match(detailStyles, /detailsMediaThumb:\s*\{[^}]*width:\s*64/);
});

test("post detail labels partial publication and delegates channel status tones to helpers", () => {
  assert.match(screen, /label: "نشر جزئي"/);
  assert.match(screen, /publishResultTone\(result\.status,\s*colors/);
  assert.match(screen, /interrupted/);
  assert.match(helpers, /status === "publishing" \|\| status === "scheduled"/);
  assert.match(screen, /الصورة المصغرة للفيديو/);
  assert.match(screen, /لا تتوفر معاينة للفيديو/);
});

test("post details constrain wide layouts and keep the viewer close inside safe insets", () => {
  assert.match(screen, /contentMaxWidth=\{880\}/);
  assert.match(screen, /top: insets\.top \+ 16/);
  assert.match(screen, /right: insets\.right \+ 16/);
});

test("post detail screen does not render the removed post preview modal", () => {
  assert.doesNotMatch(screen, /PostPreviewModal/);
  assert.doesNotMatch(screen, /previewOpen/);
  assert.doesNotMatch(screen, /setPreviewOpen/);
});

test("detail screen offers retry CTA for failed channels", () => {
  assert.match(screen, /إعادة محاولة القنوات المتعثرة/);
});

test("detail screen fetches missing post by id and offers load-more fallback", () => {
  assert.match(screen, /getPost\(routeId\)/);
  assert.match(screen, /cachePost\(mapApiPost\(item\)\)/);
  assert.match(screen, /تحميل منشورات أقدم/);
  assert.match(screen, /إعادة محاولة جلب المنشور/);
});

test("studio context exports mapApiPost and cachePost for deep-link hydration", () => {
  const studio = readFileSync(
    new URL("../../context/StudioContext.tsx", import.meta.url),
    "utf8",
  );
  assert.match(studio, /export function mapApiPost/);
  assert.match(studio, /cachePost: \(post: Post\) => void/);
  assert.match(studio, /cachePost: \(post\) =>/);
});

test("detail screen guards actions with pending state and explains publish vs approve", () => {
  assert.match(
    screen,
    /const actionBusy = approving \|\| deleting \|\| statusAction !== "idle" \|\| publishing/,
  );
  assert.match(screen, /جارٍ الإرسال للمراجعة…/);
  assert.match(screen, /جارٍ حفظ المسودة…/);
  assert.match(screen, /disabled=\{actionBusy\}/);
  assert.match(screen, /الاعتماد هو المسار المعتاد/);
  assert.match(screen, /النشر التلقائي متوقف حالياً/);
});

test("detail screen shows explicit no-media state, labeled dates, and resilient viewer", () => {
  assert.match(screen, /لا توجد وسائط مرفقة بهذا المنشور/);
  assert.match(screen, /primaryDateLabel/);
  assert.match(screen, /رسالة المصدر:/);
  assert.match(screen, /أُنشئ:/);
  assert.match(screen, /موعد النشر:/);
  assert.match(screen, /viewerImageStatus/);
  assert.match(screen, /تعذّر عرض الوسيط داخل العارض/);
  assert.match(screen, /PanResponder/);
  assert.match(screen, /اسحب للتنقل بين الوسائط/);
});

test("analytics panel uses consistent header and safe refresh/error UX", () => {
  const panel = readFileSync(
    new URL("../analytics/PostAnalyticsHistoryPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(panel, /DetailsSectionHeader/);
  assert.doesNotMatch(panel, /SectionTitle/);
  assert.match(panel, /query\.isFetching/);
  assert.match(panel, /ActivityIndicator/);
  assert.match(panel, /enabled:\s*scopeReady/);
  assert.match(panel, /جارٍ تجهيز مساحة العمل/);
  assert.match(panel, /إعادة محاولة تحميل السجل التاريخي/);
});

test("analytics bar chart preserves zero values and exposes each reading to screen readers", () => {
  const chart = readFileSync(
    new URL("../analytics/AnalyticsBarChart.tsx", import.meta.url),
    "utf8",
  );
  assert.match(chart, /if \(usable\.length === 0\)/);
  assert.match(chart, /maximum === 0/);
  assert.match(chart, /accessible\s+accessibilityRole="text"/);
  assert.match(chart, /accessibilityLabel=\{`\$\{item\.label\}:/);
});

test("analytics controls meet 44px touch targets and visible control contrast", () => {
  const dashboard = readFileSync(
    new URL("../analytics/AnalyticsScreen.tsx", import.meta.url),
    "utf8",
  );
  const history = readFileSync(
    new URL("../analytics/PostAnalyticsHistoryPanel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    dashboard,
    /const queryEnabled =\s*scopeReady && period\.valid && \(isLocalAuthDisabled \|\| Boolean\(userId\)\)/,
  );
  assert.match(dashboard, /enabled:\s*queryEnabled/);
  assert.match(dashboard, /chip:\s*\{[^}]*minHeight:\s*44/);
  assert.match(dashboard, /dateInput:\s*\{[^}]*minHeight:\s*44/);
  assert.match(dashboard, /pageButton:\s*\{[^}]*minHeight:\s*44/);
  assert.match(dashboard, /borderColor: colors\.controlBorder/);
  assert.match(history, /chip:\s*\{[^}]*minHeight:\s*44/);
  assert.match(history, /colors\.controlBorder/);
});
