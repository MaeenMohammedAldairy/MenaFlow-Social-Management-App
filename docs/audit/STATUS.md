# الحالة الحيّة للتدقيق — MenaFlow

وثيقة واحدة حيّة تختصر الوضع الحالي. التقارير المفصّلة نُقلت إلى `docs/archive/`
في 2026-11-30 وسجل تاريخي فقط — تُقرأ عند الحاجة للتفاصيل، لكن هذه الصفحة هي
المرجع المعتمد للحالة.

**آخر إصلاح واجهة (2026-12-08):** جولة إصلاح UI/UX شاملة (53 ملفاً) — إغلاق
بقايا نمط `primary` على `accent` في الشرائح المختارة (13 موضعاً)، نص أبيض على
`warningSoft` (1.08:1)، ثلاث توكنات دون AA (`mutedForeground` 4.39–4.44،
`instagram` داكن 4.39)، خصائص RTL فيزيائية (خط الوارد الزمني، تاريخ الرد، شارات
الصور، زوايا الأسطح)، رفع 28 هدف لمس إلى 44px، `useColors` بمرجع ثابت (67
مستخدماً)، إزالة الحشو الميت أسفل صفحات الويب العريض، اختبار حارس للتباين.
التفاصيل: `menaflow-ui-fixes-2026-12-08.md`.

**آخر تحقق:** 2026-12-09 (`pnpm verify`: `eslint .` + `typecheck` + **2228** اختباراً ناجحاً / **0** فاشل / **20** متخطّى بلا خادم PG؛ بناء كامل `pnpm build` للخادم ولوحة المالك وتصدير Expo ويب؛ فحص انحراف Drizzle — 56 جدولاً و76 ملف هجرة SQL — وOrval بلا فرق؛ وبوابة CI تفرض تشغيل ملفات PG الـ17 كلها بلا تخطّي PG على `postgres:16-alpine`).

**آخر تنفيذ (فرع `arena/c8c8110f-menaflow-social-management-app`):** تدقيق وإصلاح شامل عبر الخادم والواجهة والسكربتات (مع دمج `main` #185 و#186): عزل Clerk hooks خلف `isLocalAuthDisabled` في `menaflow-mobile` ودعم `PROVISIONAL` وإعادة تسجيل التوكن عند الإطلاق في `push-notifications.ts`، استعادة حالة `StudioContext` عند تلف التخزين، تطهير ترويسات ومسارات `server/serve.js` وfallback التطوير، بث وسائط المنتجات عبر `stream/promises` `pipeline`، حراسة إعدادات الإنتاج والتنبيهات في `owner-alerts`/`owner-access`، السماح لـEvolution بـ`http:` الداخلي في الإنتاج لمضيفات loopback ومضيف Compose `evolution` فقط، تمرير توكن إلغاء اشتراك Meta عبر `Authorization: Bearer` في `workspace-deletion.ts`، تحصين نبضة SSE في `posts-read.ts` بـ`.unref?.()`، تحسين `expo-push-client.ts`/`push-receipts.ts`/`push-notifications.ts` (دفع وإيصالات حتى 100/1000، احترام `429 Retry-After`، تسوية `unnest` دفعة واحدة، والاحتفاظ بتقارير الحصة 90 يوماً وتنظيف الإيصالات القديمة)، تحويل `PostgresRateLimitStore` للإغلاق الآمن (`503 SERVICE_UNAVAILABLE`) عند تعذر PostgreSQL، استثناء `/api/owner` من `apiRateLimit`، إضافة ترويسات `RateLimit` على `/api/ai/content`، وإضافة العامل رقم 29 `rate-limit-retention` إلى جانب `push-token-retention` في `app-workers.ts`؛ إضافة مقاييس الدفع والإيصالات إلى `GET /api/owner/overview` وبطاقتها في `owner-console`؛ توحيد `periodKey` في `/api/owner`، تمرير `PGPASSWORD` عبر البيئة وتثبيت `--schema=public` في `scripts/db-backup.mjs`، مواءمة `Dockerfile`/`compose.yml`/`ci.yml`/`package.json` (`engines`) والوثائق (73 هجرة، **19** ملف PG، **29** عاملاً في `app-workers.ts`)، وإضافة وتحديث اختبارات الانحدار.

## بوابات التحقق

| البوابة | النتيجة |
|---|---|
| فحص الأنواع الكامل (`pnpm run typecheck`) | 0 أخطاء (`lib/*` + `api-server` + `menaflow-mobile` + `owner-console`) |
| `pnpm lint` | نظيف (يشمل السكربتات والجوال ولوحة المالك + `react-hooks/rules-of-hooks` + `exhaustive-deps`) |
<<<<<<< HEAD
| `pnpm test` (بلا خادم PG) | **2231 ناجح / 0 فاشل / 21 متخطّى** (من 2252 اختباراً) — ومع `MENAFLOW_REQUIRE_PG=true` على PG حقيقي: **2264 ناجح / 0 فاشل / 1 متخطّى** (من 2265) |
| بوابة اختبارات PG (`verify-pg-tap.mjs`) | **مُشغَّلة على PostgreSQL 19 حقيقي محلياً**: `Verified 20 PostgreSQL test files ran with 0 failures (2264 passed, 1 non-PG skips)`؛ و`verify-migrations.mjs` طابق **78 هجرة** على قاعدة صفرية (58 جدولاً) |
| هجرات PostgreSQL — الحالة الحيّة | **مُطبَّقة** على مشروع MenaFlow (`qznbujvanjvkfxpehcbq`): `20261209211208_extraction_album_completion_reasons` ثم `20261209213944_extraction_album_member_deleted_reason` ثم `20261209214235_extraction_album_media_unknown_reason` (2026-12-09). القيد `mena_whatsapp_product_extraction_job_reason_check` = **17 كوداً** و`convalidated = true` على 576 وظيفة، وكل كود جديد مُختبر بالقبول ثم التراجع (0 تسرّب) |
| هجرات PostgreSQL (`supabase/migrations/`) | **78 ملف هجرة SQL** متتبّع؛ `verify-migrations.mjs` طبّقها كلها بالترتيب على قاعدة صفرية (58 جدولاً)، وCI يعيد الفحص |
=======
| `pnpm test` (بلا خادم PG) | **2238 ناجح / 0 فاشل / 21 متخطّى** (من 2259 اختباراً) — ومع `MENAFLOW_REQUIRE_PG=true` على PG حقيقي: **2270 ناجح / 0 فاشل / 1 متخطّى** (من 2271) |
| بوابة اختبارات PG (`verify-pg-tap.mjs`) | **مُشغَّلة على PostgreSQL 19 حقيقي محلياً**: `Verified 20 PostgreSQL test files ran with 0 failures (2270 passed, 1 non-PG skips)`؛ و`verify-migrations.mjs` طابق **79 هجرة** على قاعدة صفرية (58 جدولاً) |
| هجرات PostgreSQL — الحالة الحيّة | **مُطبَّقة** على مشروع MenaFlow (`qznbujvanjvkfxpehcbq`): `20261209211208_extraction_album_completion_reasons` ثم `20261209213944_extraction_album_member_deleted_reason` ثم `20261209214235_extraction_album_media_unknown_reason` ثم `20261209221926_extraction_album_orphan_reason` (2026-12-09). القيد `mena_whatsapp_product_extraction_job_reason_check` = **18 كوداً** و`convalidated = true` على 576 وظيفة، وكل كود جديد مُختبر بالقبول ثم التراجع (0 تسرّب) |
| هجرات PostgreSQL (`supabase/migrations/`) | **79 ملف هجرة SQL** متتبّع؛ `verify-migrations.mjs` طبّقها كلها بالترتيب على قاعدة صفرية (58 جدولاً)، وCI يعيد الفحص |
>>>>>>> 08593c3 (fix(whatsapp): close the six deferred aggregation defects)
| انحراف المخطط (`drizzle generate`) | بلا تغيير («No schema changes, nothing to migrate» — 56 جدولاً) |
| انحراف العقد (`orval codegen`) | مطابق ومتكرر بلا فرق (`indexFiles: false` يحمي ملفات `index.ts` اليدوية) |
| البناء الكامل (`pnpm build`) | ناجح: خادم esbuild (`api-server`) + لوحة مالك Vite (`owner-console`) + تصدير Expo ويب غير هدّام إلى `dist/` |
| أسرار مسرّبة في Git | لا يوجد (حارس `.env2` وتقييد أصول التوكن) |

## المشكلات العشر (تدقيق أكتوبر 2026)

| ID | الحالة | الدليل الحالي |
|---|---|---|
| BUG-001 مفتاح التشفير الثابت | مُغلقة | تدوير عبر `ENCRYPTION_KEY_PREVIOUS`، لا fallback ثابت |
| BUG-002 صلاحية نشر إنستغرام | مُغلقة كودياً | `instagram_content_publish` في النطاقات مع اختبار — تبقى موافقة Meta |
| BUG-003 الربط الوهمي | مُغلقة | حُذف من المستودع بالكامل |
| BUG-004 الجدولة الصورية | مُغلقة | `scheduled_at` + عامل `scheduled-posts` مربوط عند الإقلاع |
| BUG-005 تزوير حالة النشر | مُغلقة | `normalizeClientSettableStatus` ترفض `published` من العميل |
| BUG-006 سياسة المالك | مُغلقة | عزل multi-tenant + حراسة إعدادات الإنتاج |
| BUG-007 بطاقة واتساب | مُغلقة | مربوطة ببيانات الاتصال الفعلية |
| BUG-008 إخفاء أخطاء المزامنة | مُغلقة | لقطة + تراجع + تمرير الخطأ للواجهة |
| BUG-009 التخزين المحلي | **مغلقة (2026-11-30)** | رفع الوسائط كان يفشل في الإنتاج بلا Supabase Storage برسالة لكل طلب؛ صار الإقلاع يرفض التشغيل بلا تخزين كائنات HTTPS |
| BUG-010 أرقام مضللة | مُغلقة | تنبيه "مؤشرات حجم وليست بيانات وصول" |

## المخاطر المتبقية (تحتاج إثباتاً ميدانياً لا مراجعة)

1. موافقة Meta على الصلاحيات وحالة التطبيق (تطوير/Live).
2. استقرار Evolution API وwebhook في الاستضافة الفعلية.
3. ديمومة قرص الوسائط والنسخ الاحتياطي.
4. لا مراقبة أعطال (Sentry أو بديل) ولا اختبارات تكامل حيّة.

## مراجعة UI/UX ونظام التصميم (2026-12-03) — منفّذة

فحص ساكن شامل + قياس تباين WCAG 2.1 فعلي، **ثم تنفيذ الدفعات الأربع كاملة**
في نفس اليوم (41 ملفاً، +3048/−2219). التقرير المفصّل وسجل التنفيذ:
`menaflow-uiux-design-system-review-2026-12-03.md` (§7).

| البند | قبل | بعد التنفيذ |
|---|---|---|
| نص `primary` على `accent` (فاتح) | 4.26:1 في 9+ مواضع | **0 نص متبقٍ** — كلها `accentForeground` (6.13:1)؛ الأيقونات فقط تبقى primary (≥3 ✓) |
| `mutedForeground` على `muted` (محاكي الرد) | 4.39:1 | الخلفية `secondary` → **4.58:1** ✓ |
| حدود الحقول التفاعلية | `border` 1.34:1 | **61 حدّاً** → `controlBorder` (3.39:1 فاتح / 3.20:1 داكن) ✓ |
| مقاييس التصميم | غير موجودة | `constants/design.ts`: خط/مسافة/نصف قطر + توكن `radius` الميت حُذف |
| البدائيات | 27 Modal/3 شرائح/صور مزدوجة | `AppSheet`/`AppChip`/`AppImage` + ترحيل شاشة المنشورات كإثبات |
| `ProductCatalogScreen` | 5472 سطراً | **3932** (أنماط + مكونات مراجعة منفصلة؛ تقسيم التبويبات مؤجّل بقرار موثّق) |
| قائمة المنشورات | بلا memo/ضبط | `PostCard` memo + معالجات ثابتة + FlatList مضبوط |
| `StudioContext` | قناة واحدة | state + actions منفصلان (`useStudioActions`)؛ compose/sources لا تُعاد رسمها بالمزامنة |
| testID | 6 | **28** لنقاط القرار الحرجة |
| Landing | H1 مزدوج + محاكاة تُقرأ | H1 واحد + المحاكاة مخفية عن AT |

**بوابات التحقق بعد التنفيذ:** typecheck 0 أخطاء · lint نظيف · الاختبارات
**1435 ناجح / 0 فاشل / 11 متخطّى** · بناء الخادم ناجح · `expo export` ناجح.

نقاط القوة (AppAlert، RTL، نحو الأعداد، الاستطلاع الموثّق، التراجع التفاؤلي)
حُفظت كما هي؛ الترحيل إلى البدائيات لم يكسر أياً منها.

## جولة إصلاح الواجهة (2026-12-08) — منفّذة

| المحور | قبل | بعد |
|---|---|---|
| إخفاقات التباين (فحص ساكن للشجرة) | 36 فاتح / 12 داكن | **0 حقيقية** (4 إيجابيات كاذبة فوق خلفيات معتمة) |
| نص `primary` على `accent` | 13 موضعاً (شرائح مختارة، قائمة جانبية نشطة، شارات) | **0** |
| أهداف لمس < 44px | 39 | **0** |
| خصائص RTL فيزيائية دلالياً | 4 (خط زمني، تاريخ، شارة صورة، زوايا سطح) | **0** |
| مفاتيح أنماط ميتة | 13 | **0** |
| `useColors` مرجع جديد كل رندر | نعم (67 مستخدماً) | **لا** |
| حشو ميت أسفل صفحات الويب العريض | 112px | 32px عند إظهار الـrail |

وأُضيف في دفعة ثانية: **عزل التركيز** في 12 نافذة كانت بلا
`accessibilityViewIsModal` (22/22 الآن)، وأدوار وصفات لـ11 ضغطة كانت بلا دور
(أزرار جماعية، أسهم معرض الصور، صور اقتراح الربط، روابط التذييل).

وأُكمل في الجولة الثالثة: توحيد **234** حجماً بكسر ٠.٥ على سلّم صحيح (لا عشريات
خارج المحاكاة التسويقية)، و**29** `testID` لتدفقات القرار، وإغلاق آخر حالة
`primary` على سطح ملوّن (لافتة إشعار واتساب).

**بوابات التحقق:** typecheck 0 أخطاء · lint نظيف · **2033 ناجح / 0 فاشل / 19
متخطّى** (7 اختبارات تباين + اختبار عزل نوافذ) · `expo export` ناجح · prettier
نظيف على الملفات الملموسة.

## قاعدة التحديث

أي تدقيق جديد يُحدّث هذا الملف أولاً (التاريخ + الجداول)، ويُحفظ تقريره
المفصّل بجانبه عند الحاجة فقط.
