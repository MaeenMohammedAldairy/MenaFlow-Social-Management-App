# فحص مسار إنشاء المنشورات ونشر المنتجات — تقرير فني

**التاريخ:** 2026-12-04
**الفرع:** `arena/6897d9a1-menaflow-social-management-app` (من `main` عند `956ef6f`)
**النطاق:** إنشاء المنشور وتعديله واعتماده وجدولته ونشره، ونشر المنتجات من الكتالوج إلى فيسبوك/إنستغرام، من الواجهة إلى قاعدة البيانات إلى Meta Graph.
**الحالة:** تقرير الفحص كما كان — ثم نُفِّذت بنوده P1 و P2 و P4 و P5 (جزئياً) و P14 في نفس اليوم. سجل ما نُفِّذ وما بقي في **§8**.

---

## 0. ملخص تنفيذي

المساران مبنيان بجودة أعلى من المتوسط بكثير: محرك نشر واحد (`meta-publishing.ts`) تستهلكه كل المسارات، وحجز ذرّي (compare-and-set) يمنع النشر المزدوج، وتعافٍ متحفظ لا يعيد النشر عندما تكون النتيجة غير مؤكدة، ورسائل خطأ عربية مترجمة، وسجل نشاط لكل محاولة، و31 اختبار وحدة للمنطق النقي (30 تمر، والوحيد الذي لم يمر سببه غياب `node_modules` لا عيب في الكود).

لكن الفحص كشف **عشرين ملاحظة**، منها **ست ذات أثر مباشر على التاجر**:

1. **تعارض عتبات التعافي:** طابور المنتجات يعتبر العملية "عالقة" بعد **10 دقائق**، بينما محرك النشر نفسه يعترف بأن نشر ألبوم إنستغرام قد يستغرق **~46 دقيقة** — والتعافي للمنشورات يستخدم **60 دقيقة** لهذا السبب بالضبط. النتيجة: `action_required` كاذب + إشعار "نتيجة غير مؤكدة" + نافذة لنشر مكرر.
2. **لا حماية من النشر المكرر على الخادم:** `requestKey` يأتي من العميل ويُحفظ في ذاكرة الشاشة فقط؛ إعادة تشغيل التطبيق = مفتاح جديد = منشور جديد على نفس الحساب.
3. **الحصة تُحسب لكل صف `mena_posts`:** نشر منتج واحد على قناتين يستهلك وحدتين، واستيراد منشور منشور مسبقاً يستهلك وحدة، ولا فحص مسبق في مسار نشر المنتجات → فشل غير مفهوم ("SUBSCRIPTION_LIMIT_REACHED:posts") داخل طابور خلفي.
4. **النشر التلقائي للاعتماد يتجاوز اختيار التاجر:** العامل يكتب قنوات الإعداد العامة على المنشور وينشر إليها، بينما رسالة التطبيق تقول "سيبدأ نشره على المنصات المختارة".
5. **`verifiedAt` لا تعني ما يُبنى عليها:** أي حفظ للمنتج بحالة `active` يختم `verifiedAt = now`، فيصبح المنتج "معتمداً" وقابلاً للنشر — وتُستخدم نفس القيمة "حقائق معتمدة" في الطلبات والردود الآلية.
6. **طابور قد لا يتقدم إطلاقاً على Vercel:** لا يوجد `crons` في `vercel.json`، وميزانية دورة العمال (25 ثانية) تُفحص **بين** العمال لا داخلهم، وعامل الاعتماد يعمل بحلقة غير محدودة → تجويع `product-publication` و`scheduled-posts`.

---

## 1. المنهجية

| ما فُحص | الملفات |
| --- | --- |
| مسارات المنشورات | `routes/posts-write.ts`, `posts-publishing.ts`, `posts-read.ts`, `posts-workflow.ts`, `posts-domain.ts`, `posts-whatsapp.ts` |
| محرك النشر | `lib/meta-publishing.ts`, `meta-publishing-media.ts`, `post-publish.ts`, `post-publish-recovery.ts`, `publish-retry.ts`, `post-readiness.ts`, `public-media-url.ts` |
| العمال | `lib/approved-posts.ts`, `scheduled-posts.ts`, `app-workers.ts`, `app-worker-pass.ts`, `worker-tick-policy.ts` |
| المنتجات | `routes/product-management.ts`, `product-publishing.ts`, `product-catalog.ts`, `product-media.ts`, `product-route-helpers.ts` |
| منطق المنتجات | `lib/product-publishing.ts`, `product-publishing-logic.ts`, `product-draft-policy.ts`, `product-validation.ts`, `product-media-storage.ts`, `notification-content.ts` |
| المخطط والقيود | `lib/db/src/schema/posts.ts`, `products.ts`, `supabase/migrations/20261104001000_workspace_subscriptions.sql` |
| الواجهة | `app/compose.tsx`, `components/content/*`, `components/products/*`, `hooks/use-content-publishing-workflow.ts`, `context/StudioContext.tsx` |
| العقد والتوثيق | `lib/api-spec/openapi.yaml`, `lib/api-zod/src/generated/api.ts`, `docs/HOW_IT_WORKS.md`, `docs/PRODUCT_PUBLICATION_RUNBOOK.md` |

**تحقق تشغيلي:** `node --experimental-strip-types --test` على `product-publishing-logic`, `post-readiness`, `product-draft-policy`, `publish-retry` → 30/31 ناجح؛ الأخير يحتاج `esbuild` من `node_modules` (غير مثبّتة في هذه البيئة). لم أستطع تشغيل `pnpm lint/typecheck` لنفس السبب.

---

## 2. خريطة المسارين (كما هي فعلاً في الكود)

### 2.1 المنشور

```
compose.tsx ──media──► POST /social/products/media (product-media-*)
     │
     └► POST /api/posts  (status: draft | review | scheduled)
             │  normalizeClientSettableStatus  ← draft/review/scheduled فقط
             │  فحص وسائط مساحة العمل (workspaceMediaIds)
             │  trigger: mena_posts_subscription_limit (حصة)
             ▼
     PATCH /api/posts/:id  (اعتماد approved ← السماح الوحيد)
             │  422 لو الجاهزية ناقصة
             ▼
   ┌─────────┴──────────────┬────────────────────────┬──────────────────┐
   │ scheduled-posts (15s)  │ approved-posts (5s)    │ POST /:id/publish│
   │ يقلب إلى publishing    │ إذا autoPublish مفعّل  │ نشر يدوي فوري     │
   └─────────┬──────────────┴────────────┬───────────┴──────────┬───────┘
             └──────────── publishClaimedPost ─────────────────┘
                                   │
                        publishPostToMeta (Graph)
                     facebook / instagram → publishResults[ch]
                                   │
                    published | failed | unknown + إشعار + حدث
                                   │
                 post-publish-recovery (60 دقيقة) للصفوف المعلّقة
```

### 2.2 المنتج

```
POST /api/social/products (status=active → verifiedAt=now فوراً)
   أو PUT /:id  (أي تعديل + active → verifiedAt=now من جديد)
        │
POST /api/social/products/publish  { requestKey, productIds[], targets[] }
        │  شروط: اتصال واحد مطابق + authorizationVerifiedAt + صلاحيات + توكن
        │         active && verifiedAt + لا مانع حقول
        ▼
mena_product_publication_jobs (صف لكل منتج × قناة × حساب)
        │  unique (workspace, request_key, product, channel, account)
        ▼
product-publication worker (كل 3s، دفعة 2، SKIP LOCKED)
        │  preparePost: يتحقق من المنتج → ينشئ صف mena_posts (status=publishing)
        │  publishPostToMeta للقناة الواحدة
        ▼
published | failed | action_required  + permalink + إشعار
```

---

## 3. النتائج

> الرمز: **P1..P20**. الخطورة: 🔴 حرجة، 🟠 عالية، 🟡 متوسطة، 🔵 منخفضة.

### 🔴 P1 — عتبة "العلوق" في طابور المنتجات (10 دقائق) أقصر من أطول نشر مشروع (~46 دقيقة)

**الدليل**
- `artifacts/api-server/src/lib/product-publishing.ts:268`
  ```ts
  const staleBefore = new Date(Date.now() - 10 * 60_000);
  // processing && updatedAt < staleBefore → action_required / PUBLISH_RESULT_UNCERTAIN
  ```
- نفس المستودع يوثّق في `lib/post-publish-recovery.ts` أن أطول نشر ممكن ≈ **46 دقيقة** (10 حاويات ألبوم × 120s طلب + 120s معالجة + حاوية الألبوم + النشر)، ولهذا اختار للمنشورات **60 دقيقة**:
  ```ts
  export const STALE_PUBLISHING_AFTER_MS = 60 * 60_000;
  ```
- `updatedAt` للوظيفة لا يُحدَّث أثناء النشر: `processPublicationJob` يكتب النتائج على **جدول المنشورات** فقط، و`updateJob` يُنادى في النهاية (`product-publishing.ts:189-250`).

**الأثر**
1. عملية نشر إنستغرام سليمة (ألبوم/ريل بطيء) تُقلب إلى `action_required` مع إشعار "نتيجة النشر غير مؤكدة".
2. المنشور المرتبط يُكتب `failed / PUBLISH_RESULT_UNCERTAIN` بينما النشر لا يزال جارياً — فيرى التاجر فشلاً كاذباً ويُغرى بإعادة النشر ⇒ **منشور مكرر** (وهذا بالضبط ما تمنعه `post-publish-recovery`).
3. عند اكتمال النشر فعلاً، تُكتب الوظيفة `published` فوق `action_required` — أي أن الحالة الظاهرة تعتمد على توقيت عشوائي، وتُرسل إشعارات متعارضة.

**الإصلاح المقترح**
- توحيد العتبة: `import { STALE_PUBLISHING_AFTER_MS }` واستخدامها في طابور المنتجات، أو الأفضل:
- **نبضة تقدّم**: `updateJob(job, {})` (تحديث `updatedAt` فقط) قبل كل نداء Graph، واعتبار العتبة مبنية على آخر نبضة + هامش. عندها يمكن الإبقاء على عتبة قصيرة (5 دقائق) بلا مخاطرة.
- في مسار التعافي: لا تكتب `failed` على المنشور إذا كان `publishResults[channel].status === "publishing"`؛ اكتب `unknown` (كما يفعل `reconcileInterruptedPublish`) بدل `failed`، لأن `failed` تعني "لم يصل" في ذهن التاجر.

---

### 🔴 P2 — لا حماية خادمية من النشر المكرر لمنتج على نفس الحساب

**الدليل**
- القيد الفريد `mena_product_publication_job_request_product_channel_key` يحمي **داخل نفس `requestKey`** فقط (`lib/db/src/schema/products.ts:589-596`).
- `requestKey` يأتي من العميل: `posts[].requestKey` يُتحقق من شكله فقط (`routes/product-publishing.ts:106-118`).
- في التطبيق المفتاح **حالة React** لا تُحفظ: `ProductCatalogScreen.tsx:915-918` (`pendingRequestKey ?? randomUUID()`)، ويُصفَّر بعد النجاح (`:555`). إغلاق التطبيق أو إعادة تحميل الشاشة ⇒ مفتاح جديد.
- لا يوجد أي فحص على الخادم لوجود وظيفة `published` سابقة لنفس (منتج، قناة، حساب).
- الواجهة تنبّه فقط: `ProductPublishModal.tsx:384-400` ("المتابعة ستنشئ منشورًا جديدًا").

**الأثر:** ضغطة مزدوجة بعد إعادة التشغيل، أو رجوع تلقائي من شاشة توقف، ⇒ منشوران متطابقان على صفحة التاجر. الأثر تجاري مباشر (إزعاج المتابعين، حذف يدوي، مظهر غير احترافي) وأحياناً حظر مؤقت من Meta.

**الإصلاح المقترح (بأقل تغيير)**
1. في `POST /social/products/publish`: ابحث عن وظيفة `published` لنفس `(workspaceId, productId, channel, accountId)` خلال نافذة (مثل 24 ساعة) — إن وُجدت ولا يوجد `body.confirmRepublish === true` فأعد `409 PRODUCT_ALREADY_PUBLISHED` مع قائمة `alreadyPublished[]` (نفس نمط `alreadyPublished` في مسار نشر المنشور).
2. حفظ `pendingRequestKey` في `AsyncStorage` مقترناً ببصمة (productIds + targets) واسترجاعه عند فتح الشاشة — يمنع التكرار داخل نفس الجهاز بلا تغيير في العقد.

---

### 🔴 P3 — حصة المنشورات تُستهلك لكل قناة ولكل استيراد، وبلا فحص مسبق في نشر المنتجات

**الدليل**
- المحفّز في قاعدة البيانات يزيد العدّاد عند **كل** INSERT على `mena_posts`:
  `supabase/migrations/20261104001000_workspace_subscriptions.sql:60-131` (`AFTER INSERT ... posts_created + 1`).
- نشر منتج على قناتين = وظيفتان = **صفَّان** في `mena_posts` (`lib/product-publishing.ts:135`).
- استيراد منشور Meta قائم يُنشئ صف `mena_posts` بحالة `published` → يستهلك وحدة حصة:
  `routes/product-management.ts:382`.
- مسار نشر المنتجات لا يفحص الحصة قبل `202`: لا استدعاء لـ `consumeSubscriptionUsage` ولا قراءة للاستخدام (`routes/product-publishing.ts:100-246`).
- الفشل يظهر في الطابور الخلفي كـ `last_error = "SUBSCRIPTION_LIMIT_REACHED:posts"` مصنّفاً `failed` (قابل لإعادة المحاولة بلا جدوى)، والإشعار يقع على النص العام لأن المفتاح غير موجود في `PUBLISH_FAILURE_REASONS` (`lib/notification-content.ts:112-131`).

**الأثر:** التاجر على خطة Free (10 منشورات) يبدأ "نشر 5 منتجات على قناتين" فيرى 5 عمليات تفشل برسالة عامة، مع استهلاك جزئي للحصة. والأخطر أن **استيراد المحتوى القديم** يُحاسب عليه.

**الإصلاح المقترح**
- تحديد معنى الوحدة: هل هي "منشور محرَّر" أم "عملية نشر"؟ الأنسب تجارياً: **الوحدة = منتج × حملة، لا قناة**. عملياً: لا تنشئ صف `mena_posts` منفصلاً لكل قناة — أنشئ صفاً واحداً بقناتين (كما يفعل المسار اليدوي) ووظيفتين مرتبطتين به. هذا يقلّل الصفوف للنصف ويجعل سجل المحتوى صادقاً (منشور واحد بقناتين، لا "منشوران").
- استثناء الاستيراد من الحصة: عمود `counts_toward_quota` أو تعديل المحفّز ليستثني `source_type IN ('meta_import')`.
- فحص مسبق في المسار: `used >= limit` ⇒ `403` برسالة عربية + `notifyQuotaExhausted` (الدالة موجودة في `push-notifications.ts:427` وغير مستخدمة لهذا المقياس).
- إضافة أكواد الحصة والصلاحيات إلى `PUBLISH_FAILURE_REASONS`.

---

### 🔴 P4 — "النشر التلقائي للاعتماد" ينشر على قنوات الإعداد العامة، لا قنوات المنشور، ويكتبها على الصف

**الدليل**
- `artifacts/api-server/src/routes/posts-domain.ts:126-141`:
  ```ts
  const [claimed] = await db.update(posts).set({
    status: "publishing",
    channels,                 // ← قنوات mena_content_settings، لا قنوات المنشور
    autoPublish: true,
    autoPublishChannels: channels,
    ...
  ```
- ثم `publishClaimedPost({ post: claimed, channels, ... })` أي النشر إلى نفس القنوات (`:150-158`).
- رسالة التطبيق عند الاعتماد: «تم اعتماد المنشور، وسيبدأ نشره **على المنصات المختارة**» `hooks/use-content-publishing-workflow.ts:127-128`.

**الأثر:** منشور اختار له التاجر إنستغرام فقط (مثلاً لأنه لا يريد منشوراً على الصفحة) يُنشر على فيسبوك أيضاً بمجرد تفعيل النشر التلقائي على القناتين. وإذا فشلت القناة غير المرغوبة يصبح المنشور `failed` كله رغم نجاح القناة المطلوبة.

**الإصلاح المقترح (سطران + اختبار)**
```ts
const postChannels = publishableChannels(claimed.channels).filter((c) => channels.includes(c));
const target = postChannels.length > 0 ? postChannels : channels; // أو: أعد المنشور للمراجعة
```
الأفضل: إذا لم يتقاطع اختيار المنشور مع إعداد النشر التلقائي ⇒ أعِد المنشور إلى `review` مع سبب واضح (نمط `POST_...` الموجود)، ولا تنشر على قناة لم يخترها التاجر. وأضف اختباراً في `posts-domain.test.mjs` (موجود) يثبت ذلك.

---

### 🟠 P5 — الطابور قد لا يتقدم إطلاقاً على بيئة serverless، وعامل واحد قد يُجوّع البقية

**الدليل**
- `vercel.json` في جذر المستودع لا يحتوي `crons` (تحويلات Expo فقط). التوثيق نفسه يقول إن الأمر "قرار نشر" (`docs/PRODUCTION_DEPLOYMENT.md:67`).
- ميزانية الدورة تُفحص **بين** العمال فقط: `lib/app-worker-pass.ts:96-110`؛ لا شيء يوقف عاملاً تجاوز ميزانيته.
- `publishApprovedPosts` حلقة `while (true)` على كل المساحات المفعّلة، بلا سقف عددي ولا سقف زمني (`routes/posts-domain.ts:87`)، وكل نشر Graph قد يستغرق دقائق.
- ترتيب العمال: `scheduled-posts` (15s) → `approved-posts` (5s) → … → `product-publication` (3s) في ذيل القائمة (`lib/app-workers.ts:96,108,252`).

**الأثر:** مساحة واحدة فيها 50 منشوراً معتمداً تجعل دورة العمال تتجاوز الميزانية كل مرة ⇒ `product-publication` وكل ما بعده يظهر `deferred` **دائماً**، والطلبات المجدولة تتأخر. وعلى Vercel بلا cron، لا تتحرك الطوابير أصلاً إلا إذا فتح التاجر التطبيق — وهي الحادثة الموثقة في 2026-11-27.

**الإصلاح المقترح**
- سقف لكل عامل: `min(25, N)` منشوراً لكل دورة في `publishApprovedPosts` (حقل `processed` موجود، والبقية في الدورة القادمة).
- `deadline` داخلي يمرَّر إلى العمال الطويلة، أو على الأقل فحص `Date.now()` داخل حلقة الاعتماد والكشف عن `deferred` صريح.
- إعادة ترتيب العمال: النشر أولاً (`scheduled-posts`, `product-publication`, `approved-posts`) لأنها عمليات موجّهة للمستخدم، ثم الأرشفة/التنظيف.
- إضافة `"crons": [{ "path": "/api/internal/worker-tick", "schedule": "* * * * *" }]` إلى `vercel.json` مع `CRON_SECRET` (أو خدمة عامل طويلة العمر) — وإلا فالميزات الزمنية (الجدولة، النشر التلقائي) غير موثوقة تشغيلياً.

---

### 🟠 P6 — `verifiedAt` ليست "مراجعة بشرية": أي حفظ بحالة `active` يختمها، وتعديل حقل واحد يعتمد كل الحقول

**الدليل**
- `routes/product-management.ts:322` (إنشاء): `verifiedAt: input.status === "active" ? now : null`
- `routes/product-management.ts:525` (تعديل): نفس السطر — حتى لو عدّل التاجر حقل السعر فقط في منتج مستخرج آلياً
- `routes/product-management.ts:773` (استيراد منشور)
- المحرك يعتبرها بوابة نشر: `lib/product-publishing-logic.ts:19-23`، ومسار النشر أيضاً (`routes/product-publishing.ts:175-183`)
- وتُستخدم "حقائق معتمدة" في الطلبات والردود الآلية: `lib/order-validation.ts:318`, `lib/meta-order-intake.ts:213`, `lib/meta-auto-reply-worker.ts:124-161`

**الأثر**
1. مسار المراجعة الحقيقي (اقتراح مستخرج → مسودة `verifiedAt = null`) يمكن تجاوزه عملياً بحفظ المنتج كـ active من النموذج مباشرة — بلا أي مراجعة.
2. تعديل السعر فقط "يعتمد" وصفاً ومواصفاتٍ لم يرها أحد، ثم تُستخدم هذه "الحقائق" في الرد الآلي على العملاء ⇒ خطر معلومات خاطئة موجّهة للعميل.

**الإصلاح المقترح**
- أبقِ `verifiedAt` كما هي، لكن **أضف قاعدة**: إذا تغيّر أي حقل يدخل في النشر (`name, description, price, currency, availability, mediaUrls`) ⇒ `verifiedAt = null` ما لم يأتِ الطلب من فعل اعتماد صريح (`POST /products/:id/verify`) مع `body.verifiedFields`.
- الأفضل متوسط المدى: عمود `reviewed_fields jsonb` أو `verified_snapshot jsonb` (بصمة الحقول المعتمدة)، ويُقارن عند النشر.
- الحد الأدنى الآن (تغيير سطرين): في `PUT`، إذا كانت `productPublicationBlockers` غير فارغة قبل التعديل ⇒ `verifiedAt = null`، والتعامل مع AUTO_REPLY/الطلبات على أنها "بيانات غير معتمدة".

---

### 🟠 P7 — المنشور المنشور قابل للتعديل والنص الحي لا يتغيّر؛ وتعديل المنتج لا يحدّث المنشور الحي

**الدليل**
- `routes/posts-write.ts:225-236`: المنع يقتصر على `status === "publishing"`. بعد `published` يمكن تعديل `title/body/channels/mediaUrls/metadata` بحرية.
- `routes/product-management.ts:456-600`: تعديل المنتج لا يمسّ الوظائف المنشورة ولا المنشورات المرتبطة (`.lastError`، `permalink` ثابت).
- محرك النشر يتخطى القناة `published` فقط عند إعادة المحاولة (`lib/meta-publishing.ts`)، ويستخدم **النص الحالي** للقناة الأخرى.

**الأثر**
1. سجل المحتوى يقول نصاً مختلفاً عمّا هو حي على فيسبوك، بلا أي إشارة.
2. منشور نُشر على فيسبوك وفشل على إنستغرام: تعديل النص ثم إعادة المحاولة ⇒ نصان مختلفان على القناتين.
3. منتج منشور: تعديل السعر في الكتالوج لا يحدّث المنشور ⇒ العميل يرى سعراً قديماً ويطلب به (وهذا يضرب مسار الطلب مباشرة).

**الإصلاح المقترح**
- قفل المحتوى بعد `published`: إما رفض تعديل `body/mediaUrls` (`409 PUBLISHED_CONTENT_IMMUTABLE`) والسماح بالبيانات الوصفية فقط، أو تسجيل "تعديل بعد النشر" وعرض تحذير صريح للمراجع.
- للمنتجات: عند تعديل حقل يظهر في المنشور ووجود `publicationHistory`، اعرض تنبيهاً في التطبيق («المنشور المنشور يحمل النص السابق») و/أو أضف إجراء "تحديث المنشور الحي" عبر `POST /{post-id}` على Graph (تعديل رسالة منشور الصفحة ممكن؛ إنستغرام لا يقبل تعديل النص ⇒ إعادة نشر مع أرشفة).
- في الكتالوج، علامة `stale` على سجل النشر (`published snapshot ≠ current product`) — بدل ترك `permalink` يبدو صحيحاً.

---

### 🟠 P8 — بوابتا اتصال غير متناسقتين بين المنشورات والمنتجات

**الدليل**
- مسار المنتجات يرفض اتصالاً بلا `authorizationVerifiedAt`:
  `routes/product-publishing.ts:60-72` → `META_PERMISSIONS_UNVERIFIED`
- محرك نشر المنشورات يعتبر القائمة الفارغة "غير معروفة" ولا يحجب:
  `lib/meta-publishing.ts:120-145` (`if (!connection.authorizationVerifiedAt) return null;`)

**الأثر:** مساحة ربطت Meta قبل تسجيل الصلاحيات تنشر المنشورات ولا تنشر المنتجات أبداً، برسالة "تحقق من صلاحيات…" بلا مخرج واضح. هذا يصنع تذكرة دعم يصعب تشخيصها.

**الإصلاح المقترح:** مصدر حقيقة واحد (`metaAuthorizationStatus` أو `metaPublishPreflightIssue`) يستخدمه المساران؛ ورسالة واحدة مع زر "تحقق من الصلاحيات/أعد الربط" في التطبيق. إن كان القرار هو التشدد للمنتجات، فليكن التشدد في المحرك أيضاً.

---

### 🟡 P9 — أخطاء "يلزمها إجراء" تُصنَّف `failed`، و`action_required` لا تُعاد محاولتها أبداً

**الدليل**
- `lib/product-publishing-logic.ts:126-130` (regex): يشمل `INSTAGRAM_*`, `PRODUCT_*`, `META_ACCOUNT_NOT_CONNECTED`, `PUBLISH_RESULT_UNCERTAIN` — ولا يشمل `META_ACCESS_TOKEN_EXPIRED` ولا `META_PUBLISH_PERMISSION_MISSING:<scopes>` التي يولّدها المحرك (`meta-publishing.ts:120-145`).
- مسار الإعادة يرشّح `status = "failed"` فقط: `routes/product-publishing.ts:318-330`. بعد إصلاح السبب لا يوجد مسار لتحريك `action_required` — التوثيق يقول "أعِد إرسال طلب جديد" (`docs/PRODUCT_PUBLICATION_RUNBOOK.md:441`)، لكن الوظائف القديمة تبقى في العدّاد `needsAction` إلى الأبد.

**الإصلاح المقترح**
- إضافة الكودين إلى `isProductPublicationActionRequired`.
- السماح بإعادة محاولة `action_required` من نفس الـ endpoint بعد إعادة الفحص (أعد التحقق من الاتصال/الحقول قبل الترقية إلى `queued`)، أو تنظيف الوظائف `action_required` الأقدم من X يوماً إلى `failed` مع سبب `SUPERSEDED`.

---

### 🟡 P10 — لا تراجع تلقائي (backoff)، رغم أن المخطط مهيّأ له

**الدليل:** `attempts` و`nextRunAt` موجودان (`schema/products.ts:570-576`)، لكن الطابور يختار `queued` فقط، و`attempts` يُعاد تصفيره يدوياً، و`nextRunAt` لا يُستخدم إلا عند الإنشاء/الإعادة اليدوية (`routes/product-publishing.ts:318-330`, `lib/product-publishing.ts:300-330`). المنشورات أيضاً لا تعيد المحاولة تلقائياً.

**الأثر:** أي `META_GRAPH_NETWORK_FAILED` أو `429` عابر يتحول إلى عمل يدوي، وأحياناً يبقى أياماً لأن أحداً لا ينظر إلى الكتالوج.

**الإصلاح المقترح:** في `processProductPublicationQueue`، عند فشل عابر (`META_GRAPH_NETWORK_FAILED*`, `META_HTTP_5xx`, `META_HTTP_429`) وبعد `attempts < 3` ⇒ `status = "queued"` مع `nextRunAt = now + 2^attempts × 30s`. هذا يستخدم الأعمدة الموجودة بلا ترحيل جديد.

---

### 🟡 P11 — وسائط إنستغرام: لا تحقق من الأبعاد/الصيغة قبل الطابور، و`createMediaJpeg` تحوّل فقط

**الدليل**
- `lib/whatsapp-media-storage.ts:196-202`: `.rotate().flatten().jpeg()` — بلا `resize` أو قص إلى نسبة مدعومة.
- إنستغرام يقبل 4:5…1.91:1 لصور التغذية؛ صورة 9:16 (لقطة شاشة/ستوري) ستُرفض من Meta برسالة نسبة أبعاد، بعد أن تكون العملية في الطابور.
- أنواع مقبولة عند الرفع وغير قابلة للنشر: `image/heic`, `image/heif`, `video/quicktime` (`lib/product-media-storage.ts:13-21`)، بينما النشر يرفضها لاحقاً (`INSTAGRAM_VIDEO_MP4_REQUIRED`, إلخ).
- الحد 20MB للوسيط الواحد ونسبة/مدة الفيديو غير مفحوصة إطلاقاً.

**الأثر:** فشل يظهر كـ `action_required` بعد الجدولة، والتاجر لا يفهم السبب ("إنستغرام رفض الوسائط") ولا يعرف الحل.

**الإصلاح المقترح**
- في `storeProductMedia`: حوّل HEIC/HEIF إلى JPEG (sharp مع libheif) أو ارفضها بوضوح، وحوّل MOV إلى MP4 إن أمكن أو ارفضه برسالة صريحة.
- قبل الطابور (وفي `productPublicationBlockers`): احسب أبعاد الصورة وتحقق من النسبة/الحد الأدنى (320px)، وأضف سبب `PRODUCT_MEDIA_ASPECT_UNSUPPORTED`.
- في `createMediaJpeg`: `resize({ width: 1440, height: 1440, fit: "inside", withoutEnlargement: true })` كحد أدنى لتقليل المفاجآت.

---

### 🟡 P12 — قص نص إنستغرام إلى 2200 حرف بصمت

**الدليل**
- `lib/meta-publishing.ts:621,631`: `caption: (post.body || post.title).trim().slice(0, 2200)`
- التطبيق يحذّر فقط: `app/compose.tsx:615-621`، ولا يمنع الإرسال (`submit` لا يفحص الطول).
- `post-readiness.ts` لا يحتوي أي فحص لطول النص (رغم أن `docs/HOW_IT_WORKS.md:245` يدّعي وجود `INSTAGRAM_CAPTION_LIMIT`).

**الأثر:** منشور من واتساب/منتج طويل يُنشر مقصوصاً في منتصف جملة، والمصدر في التطبيق يظهر كاملاً ⇒ فرق بين ما يراه التاجر وما يراه الجمهور.

**الإصلاح المقترح**
- إضافة `"POST_TEXT_TOO_LONG_FOR_INSTAGRAM"` إلى `PostReadinessIssue` عند تجاوز 2200 **إن كانت إنستغرام ضمن القنوات**، ورسالة تقول الرقم الزائد بالضبط.
- في المحرك: لا تقصّ صامتاً — إن تجاوز النص الحد وكانت القناة إنستغرام أعد `failed` برسالة، أو اقصر عند آخر جملة/سطر كامل مع `reason: "INSTAGRAM_CAPTION_TRUNCATED"` ليظهر في الواجهة.
- تصحيح `docs/HOW_IT_WORKS.md` §9.3 ليطابق الكود.

---

### 🟡 P13 — `metadata` القادمة من العميل تُغذّي فحوصات الجاهزية وسلوك النشر

**الدليل**
- `routes/posts-write.ts:350-357`: دمج حرّ لـ `rawBody.metadata`.
- `routes/posts-domain.ts:308-320`: الجاهزية تقرأ `metadata.sourceMediaComplete` و`sourceExpectedMediaCount` و`removedSourceMediaIds` — وكلها قابلة للكتابة من العميل.
- `lib/meta-publishing.ts:800-820`: نص إنستغرام يُقرأ من `metadata.instagramBody` بينما الجاهزية تفحص `body`.

**الأثر:** عميل بخطأ (أو نسخة قديمة) يمكن أن يتجاوز حارس "وسائط المصدر غير مكتملة" بكتابة `sourceMediaComplete: true`، أو ينشر نصاً مختلفاً عن المعاينة.

**الإصلاح المقترح**
- قائمة مفاتيح مسموحة من العميل في CREATE/PATCH (`aiGenerated*`, `instagramBody` مع تحقق أنه نص غير فارغ ومطابق للـ body إن لزم)، وأي مفتاح آخر يُهمَل.
- أو أفضل: انقل مفاتيح الجاهزية إلى أعمدة مستقلة لا يكتبها العميل (أو بادئة `server:` تُميَّز في الخدمة).
- على الأقل: في PATCH، اجعل `metadata.instagramBody` مشتقاً من `body` دائماً لباقي أنواع المصادر.

---

### 🟡 P14 — فشل "اعتمد الجاهزة" صامت تماماً

**الدليل**
- `components/content/ContentScreen.tsx:449-470`: `await onApprove(post, { silent: true }); if (!approved) break;`
- و`onApprove` مع `silent` **لا يعرض خطأً**: `hooks/use-content-publishing-workflow.ts:134-146` يمنع الإشعار في الحالتين (نجاح وفشل).
- النتيجة في الواجهة: الزر يعود إلى `اعتمد الجاهزة (N)` بلا أي تفسير (`ContentScreen.tsx:790-805`) — وإذا فشل الأول فلا شيء يحدث إطلاقاً.

**الأثر:** زر يبدو معطلاً؛ التاجر يكرر الضغط، أو يظن أن المنشورات اعتمدت.

**الإصلاح المقترح**
```ts
if (!approved) {
  showAppNotice({ title: "توقف الاعتماد", message: `اعتُمد ${done} من ${targets.length}. ${سبب آخر خطأ}`, tone: "error" });
  break;
}
```
مع تمرير سبب الخطأ من `onApprove` (أعد `{ ok, error }` أو `throw` بعد التعامل مع الحالة الصامتة).

---

### 🟡 P15 — توثيق مهم يخالف الكود في نقاط حرجة

| ما يقوله `docs/HOW_IT_WORKS.md` | الكود الفعلي |
| --- | --- |
| §9.3: فحص `INSTAGRAM_IMAGE_JPEG_REQUIRED` و`INSTAGRAM_CAPTION_LIMIT` في الجاهزية | `post-readiness.ts` فيه 4 أنواع فقط، ولا فحص JPEG/2200 |
| §9.2: `PUT /api/posts/:id` | `router.patch("/posts/:id")` فقط (`posts-write.ts:183`) |
| §9.3: "إنستغرام requires صورة (وإلا 422)" | الوسائط مطلوبة **لكل** القنوات (`post-readiness.ts:35`) |
| §9.7: `POST /products/publish ... `/publish-jobs/retry`" | صحيح، لكن `retry` يعمل على `failed` فقط |

**الأثر:** مطوّر/مراجع يعتمد على التوثيق يبني توقعات خاطئة (خصوصاً في اختبار قبول مع Meta).

**الإصلاح:** تحديث §9.2–9.7 ليطابق الكود، أو إضافة الفحوصات الناقصة (المفضّل، انظر P12/P19).

---

### 🟡 P16 — سياسة أخطاء غير متسقة عند الإنشاء: تحويل صامت للحالة

**الدليل:** `routes/posts-write.ts:108`
```ts
status: normalizeClientSettableStatus(data.status, "draft"),
```
`CreatePostBody` يسمح بـ `approved` و`published`، وكلاهما يُحوَّل صامتاً إلى `draft` (استجابة `201` بحالة مختلفة عمّا طُلب)، بينما نفس المسار يعيد `422` صريحاً للجدولة بلا موعد. التطبيق يعالجها يدوياً (`StudioContext` يحوّل `approved` → `review`).

**ملاحظة مرتبطة (الاعتماد ليس بوابة إلزامية):** مسار النشر يقبل **أي** حالة ما عدا `publishing/published` (`routes/posts-publishing.ts:304-327`)، أي أن `POST /posts/:id/publish` ينشر مسودة أو منشوراً في `review` بلا اعتماد. الواجهة لا تعرض هذا الزر إلا لـ `approved/scheduled/failed` (`ContentPostList.tsx:264-269`)، فالفجوة نظرية اليوم لكنها تُبطل ضمانة "المراجعة قبل النشر" لأي عميل آخر (ويب/سكربت/نسخة أقدم).

**الإصلاح:** `422 POST_NOT_APPROVED` عندما تكون الحالة `draft` أو `review`، أو توثيق الاستثناء صراحةً إن كان مقصوداً.

**الإصلاح:** `422` برسالة واضحة ("لا يمكن إنشاء منشور بحالة معتمد/منشور؛ أرسله للمراجعة ثم اعتمده")، أو إزالة `approved/published` من مخطط الإنشاء (تغيير عقد — يستوجب إعادة توليد العملاء).

---

### 🔵 P17 — رفض الحصة لا يرسل إشعار `quota_exhausted`

`sendPostQuotaError` (`routes/posts-domain.ts:40-50`) يعيد `403` بلغة عربية لكنه لا يستدعي `notifyQuotaExhausted` (المستخدَمة فقط لمقياس `aiGenerations` في `lib/subscriptions.ts:189`). التاجر الذي لم يفتح التطبيق لا يعرف أن الحصة انتهت. إصلاح: استدعاء الإشعار (مع `periodKey` لمنع التكرار، وهو موجود في الدالة).

---

### 🔵 P18 — حدود الخطط مكرّرة في SQL وفي TypeScript

`supabase/migrations/...workspace_subscriptions.sql:88-93` ترمّز `10/100/500`، و`lib/plan-catalog.ts:28-40` يرمّز نفس الأرقام. أي تغيير في الكتالوج لا يغيّر الحكم الفعلي. إصلاح: جدول `mena_plan_limits` تقرأه الدالة، أو على الأقل اختبار يقرأ الاثنين ويقارن (ممكن في CI بدون قاعدة بيانات بقراءة ملف الترحيل نصياً — قبيح لكنه يحمي).

---

### 🔵 P19 — منشور نصي على فيسبوك مستحيل

`post-readiness.ts:35` يرفض أي منشور بلا وسائط (لكل القنوات)، بينما المحرك يدعم منشور فيسبوك نصياً (`meta-publishing.ts:541`: `graphRequest(.../feed, { message, published: true })`)، والتوثيق يربط شرط الوسائط بإنستغرام. النتيجة: حالة استخدام مشروعة (إعلان نصي، اقتباس، سؤال) غير متاحة، وشاشة التحرير تكرّر نفس القيد (`compose.tsx:190-196`).

**القرار المطلوب منك:** هل هذا قيد منتج مقصود (المنصّة "كتالوج بصري") أم سهو؟ إن كان سهواً فالإصلاح صغير: اجعل `POST_MEDIA_REQUIRED` مشروطاً بوجود `instagram` في القنوات.

---

### 🔵 P20 — تسريبات تخزين ونصوص واجهة مضللة

- **وسائط يتيمة:** `compose.tsx` يرفع إلى `POST /social/products/media` قبل الحفظ؛ إهمال المسودة أو حذف المنشور لا يحذف الملف (لا يوجد GC؛ الحذف موجود فقط لإنهاء المساحة `lib/workspace-deletion.ts`). مع 20MB للفيديو هذا تراكم حقيقي. إصلاح: عامل دوري يحذف `product-media-*` غير المرتبطة بأي `products.mediaUrls`/`posts.mediaUrls` بعد 7 أيام.
- **عنوان مضلل:** `ProductPublishModal` عنوانه «مراجعة **وجدولة** النشر» ولا توجد جدولة للمنتجات (`components/products/ProductPublishModal.tsx:143`).
- **نص مضلل:** `statusInfo("approved", { autoPublish: true })` يقول «سيُنشر تلقائيًا **في موعده**» (`lib/content-utils.ts:47`) بينما النشر يحدث خلال ثوانٍ ولا موعد أصلاً (الجدولة حالة أخرى `scheduled`).
- **`autoPublish` على المنشور:** يُكتب `true` عند الجدولة (`scheduled-posts.ts:44`) وعند الاعتماد الآلي، فيصبح الحقل بلا معنى موحّد (هو "من بدأ النشر" لا "إعداد التاجر"). إصلاح: إعادة تسميته `triggeredBy` أو تصفير `autoPublish` بعد النشر.

---

## 4. أولويات التنفيذ المقترحة

| # | البند | الجهد | الأثر | متى |
| --- | --- | --- | --- | --- |
| 1 | P1 عتبة التعافي 10↔60 دقيقة (+ `unknown` بدل `failed`) | ½ يوم | يمنع نشراً مكرراً وإشعارات كاذبة | فوراً |
| 2 | P4 نشر المعتمد على قنوات المنشور | ½ يوم + اختبار | يمنع نشراً لقناة لم تُختر | فوراً |
| 3 | P5 سقف للاعتماد + ترتيب العمال + cron | 1 يوم | الجدولة والنشر يعملان فعلاً | فوراً |
| 4 | P3 فحص الحصة + صف واحد للقناتين + استثناء الاستيراد | 1–2 يوم (+ترحيل) | يوقف فشلاً مربكاً وخصماً مزدوجاً | هذا الأسبوع |
| 5 | P2 منع التكرار على الخادم + حفظ `requestKey` | 1 يوم | يمنع منشوراً مكرراً على الصفحة | هذا الأسبوع |
| 6 | P12/P11 فحص الطول والنسبة قبل الطابور | 1–2 يوم | يقلّل `action_required` | هذا الأسبوع |
| 7 | P14/P16/P20 نصوص وسلوك واجهة | ½ يوم | صدق الواجهة | هذا الأسبوع |
| 8 | P6/P7 دلالة `verifiedAt` + قفل المنشور المنشور | 2–3 أيام | سلامة "حقائق" الطلبات والردود | الشهر القادم |
| 9 | P9/P10 إعادة المحاولة والتصنيف | 1 يوم | تشغيل بلا تدخل | الشهر القادم |
| 10 | P8/P13/P15/P17/P18/P19 توحيد وتنظيف | متنوّع | تقليل الانحراف | مستمر |

---

## 5. ما هو جيد ويستحق الحفاظ عليه (لا تكسره أثناء الإصلاح)

1. **محرك نشر واحد** (`publishClaimedPost`) بثلاثة مداخل — أفضل قرار معماري في هذا المسار.
2. **الحجز بـ compare-and-set / `FOR UPDATE SKIP LOCKED`** في كل الطوابير.
3. **الرفض المتحفظ** للمحاولة غير المؤكدة (`decideUncertainFacebookRetry`, `verifyFacebookPost`) — يمنع التكرار على حساب السرعة، وهذا الاختيار الصحيح.
4. **`publishResults` لكل قناة على حدة** مع `attemptedAt` — يجعل التعافي ممكناً ويجعل "نشر جزئي" حالة حقيقية لا خطأ.
5. **رسائل عربية مُترجمة** في الخادم والتطبيق مع إبقاء الأكواد في السجلات (`publishFailureLabel`, `publishReasonLabel`).
6. **سجل النشاط لكل محاولة** (`mena_post_activity_events`) — أساس أي دعم عملاء لاحق.
7. **حدود مخطط api-zod** و`GET /posts/page` بمؤشر (cursor) بدل قائمة غير محدودة.

---

## 6. أسئلة قرار تحتاج جوابك (تغيّر شكل الإصلاح)

1. **معنى وحدة الحصة:** منشور محرَّر أم عملية نشر على قناة؟ (P3)
2. **هل منشور فيسبوك النصي مطلوب؟** (P19)
3. **سياسة تعديل منشور منشور:** قفل كامل، أم سماح مع تحذير؟ (P7)
4. **هل `verifiedAt` يجب أن تكون "اعتماد صريح بزر"؟** هذا يغيّر تدفق مراجعة المنتجات وواجهتها. (P6)
5. **مكان تشغيل العمال في الإنتاج:** Vercel cron (خطة Pro) أم خدمة عامل دائمة؟ (P5)

---

## 7. ما لم أتحقق منه (شفافية)

- لم أشغّل `pnpm lint / typecheck / build` ولا مجموعة الاختبارات الكاملة: لا `node_modules` في البيئة، وتثبيت المستودع (pnpm workspace + Expo + sharp) لا يتسع لدورة واحدة بأمان. شغّلت فقط الاختبارات النقية القابلة للتحميل (30/31).
- سلوك Meta الفعلي (نِسب الأبعاد، حدود الفيديو، زمن معالجة الألبوم) مأخوذ من الوثائق وقيم المهلات في الكود لا من نداء حقيقي.
- قدرة `sharp` على فك HEIC تعتمد على بناء `libheif` في صورة النشر — تحتاج تأكيداً على البيئة الفعلية.
- استنتاج "لا cron على Vercel" مبني على `vercel.json` في المستودع؛ قد يكون المجدول مضبوطاً في لوحة Vercel خارج الكود.

---

## 8. سِجل التنفيذ — ما تغيّر فعلاً (2026-12-04)

المبدأ: أصغر تعديل يعالج السبب، بلا تبعيات جديدة، واختبار لكل ما كان له اختبار. لم يُمسّ أي شيء آخر من التقرير.

### P1 — عتبة التعافي في طابور المنتجات (نُفِّذ)

- `artifacts/api-server/src/lib/product-publishing.ts:272-278`: العتبة كانت ثابتاً مكتوباً `10 * 60_000`، صارت `STALE_PUBLISHING_AFTER_MS` المستوردة من `post-publish-recovery.ts` (60 دقيقة). العتبة صارت واحدة في المستودع، فالطابوران لا يفترقان مرة أخرى.
- `product-publishing.ts:289-322`: كان العمل العالق يُكتب `failed` أعمى. صار يقرأ المنشور المرتبط، وإن كان لا يزال `publishing` يستدعي `reconcileInterruptedPublish` نفسه الذي يستخدمه عامل المنشورات: القناة التي قد تكون وصلت Meta تصير `unknown` (تمنع إعادة محاولة عمياء)، والقناة التي لم تُلمس تصير فشلاً صريحاً. الكتابة مشروطة بـ `status = 'publishing'` فلا تُطمس نتيجة وصلت أثناء القراءة.
- سلوك `action_required` والإشعار لم يتغيّرا — التغيير في *متى* يُطلقان وفي *حالة المنشور* بعدهما.

### P4 — النشر التلقائي يحترم قنوات المنشور (نُفِّذ)

- `artifacts/api-server/src/routes/posts-domain.ts:160-200`: الحجز كان يكتب قنوات *الإعداد* على المنشور (فيُنشر إلى قناة لم يخترها التاجر). صار يكتب تقاطع `publishableChannels(post.channels)` مع قنوات الإعداد، وهو التقاطع نفسه الذي يُمرَّر إلى `publishClaimedPost`.
- `posts-domain.ts:95-96, 168-188`: إن لم يكن في المنشور أي قناة يسمح بها الإعداد، يعود إلى `review` مع سبب عربي مقروء (`AUTO_PUBLISH_CHANNEL_MISMATCH`) بدل نشره على قناة لم تُطلب. لا إشعار فشل، لأنه لم يُرسل شيء.
- اختبارات: `routes/posts-domain.test.mjs` — تحديث اختبار الحجز، وإضافة «منشور مُعتمد لإنستغرام لا يُنشر إلى فيسبوك»، و«بلا قناة مشتركة يعود للمراجعة»، و«قناة لا يستطيع Meta النشر إليها لا تُحجز».

### P5 — الطابور لا يتجوّع (نُفِّذ جزئياً)

- `posts-domain.ts:88, 108, 225`: حلقة عامل الاعتماد كانت تدور على صفحات بلا حد. صار لها سقف زمني `APPROVED_POSTS_PASS_BUDGET_MS = 15_000` (مثل `scheduled-posts`) ومخرج ثالث: إن انتهت صفحة بلا تقدّم (`progressed = false`) تتوقف الدورة بدل إعادة قراءة نفس الصفوف.
- `lib/app-workers.ts:127-139`: `product-publication` كان آخر القائمة، بعد العمال الثقيلة، فـ`runWorkerPass` يؤجله كل مرة تنفد الميزانية (25 ثانية بين العمال). نُقل ليكون بعد `post-publish-recovery` مباشرة، وحُذف تعريفه القديم من نهاية القائمة (كان مكرراً).
- **لم يُنفَّذ:** إضافة `crons` إلى `vercel.json`. تحتاج قرارك، ولها تفصيل تقني: مسار `POST /api/internal/worker-tick` يستقبل POST فقط، وVercel Cron لا يرسل إلا GET، فالتوصية المنشورة في `docs/PRODUCTION_DEPLOYMENT.md:67` لا تعمل كما هي. وهذا قرار نشر (أي مشروع Vercel، وأي خطة).

### P2 — منع التكرار على الخادم (نُفِّذ)

- `lib/product-publishing-logic.ts:48-92`: دالتان نقيّتان — `publicationPairKey` (منتج + قناة + حساب) و`inFlightPublicationPairs` (أي أزواج الطلب لها وظيفة `queued`/`processing`).
- `routes/product-publishing.ts:226-250`: قبل الإدراج، إن كان لأي زوج في الطلب وظيفة حيّة، يُرفض الطلب بـ `409 PRODUCT_PUBLICATION_IN_FLIGHT` ورسالة عربية تشرح الانتظار. هذا يسدّ الحالة التي لا يستطيع `requestKey` سدّها: إعادة تشغيل التطبيق، جهاز ثانٍ، أو ضغطة ثانية بعد اختفاء المؤشر.
- لا يمنع النشر المتعمد مرة أخرى بعد انتهاء الوظيفة (`published`/`failed`/`action_required` تُستثنى صراحة).
- اختبارات: `lib/product-publishing-logic.test.mjs` (+2).

### P3 — فحص الحصة قبل الإدراج (نُفِّذ الجزء الآمن)

- `routes/product-publishing.ts:252-271`: المتجر كان يطلب عشر منشورات، فتفشل تسع داخل طابور خلفي بسبب `SUBSCRIPTION_LIMIT_REACHED:posts` بصيغة لا تصل إلى شاشة يقرأها. صار المسار يحسب المتبقي من `getSubscriptionOverview` (الخطة الفعلية: تجربة/مدفوعة/مجاني) ويقارنه بعدد الوظائف قبل أي إدراج، ويرفض بـ `409 POSTS_QUOTA_INSUFFICIENT` مع `remaining/limit/requested`.
- **لم يُحسم:** وحدة الحصة نفسها (منشور محرَّر أم عملية نشر على قناة). الفحص يستخدم الوحدة القائمة اليوم (صف `mena_posts`) حتى تقرر، ولا يتعارض مع أي اختيار لاحق.

### P14 — إخفاء فشل الاعتماد (نُفِّذ)

- `hooks/use-content-publishing-workflow.ts:134-148`: كان `silent` يخفي رسالة الفشل أيضاً، و`onApprove` يرجع `false` بلا أي أثر مرئي، فالاعتماد الجماعي يتوقف عند أول فشل والزر يبدو بلا وظيفة. صار `silent` يخفي رسالة *النجاح* فقط، والفشل يعرض «تعذر اعتماد «عنوان المنشور»» مع سبب الخادم.

### ما بقي مفتوحاً عند كتابة §8 — **تحديث لاحق في نفس اليوم (انظر §19)**

> نُفِّذت لاحقاً في نفس اليوم بنود P5 (GET/POST)، P6، P7 (قفل المحتوى)، P9، P10، P12، P13، P15 (الوثائق المتعلقة بالنشر)، P19، وجزء استثناء `meta_import`/توحيد فترة الحصة من P3/P18. التفاصيل والملفات والاختبارات في **§19**؛ وما بقي قرار منتج أو نشر مسجّل هناك صراحة.

### التحقق

- `node --experimental-strip-types --experimental-test-module-mocks --test` من جذر المستودع: **1259 ناجحاً، 42 فاشلاً**، وكل الفاشلة سببها حزم غير مثبّتة في هذه البيئة (`pino`, `pg`, `sharp`, `express`, `esbuild`, `zod`, `libphonenumber-js`, `@tanstack/react-query`, `@clerk/express`) لا كود تغيّر. قبل التعديلات ومن دون `drizzle-orm` كان التشغيل يتوقف عند أول ملف؛ ثُبِّت `drizzle-orm@0.45.4` خارج المستودع ليصبح تشغيل الاختبارات ممكناً.
- الملفات المتغيرة لا تحتوي خطأ تحليل: تحميلها عبر Node (strip-types) يصل إلى `ERR_MODULE_NOT_FOUND` للحزم الغائبة فقط.
- **لم يُشغَّل** `pnpm typecheck` ولا `lint` (تحتاج `node_modules` الكاملة)، ولا يوجد اختبار مسار لـ`product-publishing.ts` لأن وحدة `push-notifications` تُستورد بلا امتداد فتفشل في محلّل Node المباشر — لذلك غطّيت المنطق النقي في `product-publishing-logic.ts` وتركت ربط المسار بلا اختبار وحدة، مذكوراً هنا صراحةً.

---

## 9. نافذة «مراجعة وجدولة النشر» — ما وجدته بعد شكوى «0 حساب» (2026-12-04)

الفحص انطلق من حالة عملية: منتج واحد محدد، حسابان متصلان وجاهزان، والنافذة تقول «إجمالي العمليات: 0» و«المحدد: 0».

### ما ليس خللاً

المطابقة سليمة: `ProductCatalogScreen.tsx:847-853` تصفّي الحسابات بـ`authorizationStatus === "ready"` وتبني المفتاح `channel:accountId` نفسه الذي يُقلبه `ProductPublishModal.tsx:296-298`. المشكلة أن `selectedTargetKeys` تبدأ فارغة (`ProductCatalogScreen.tsx:225-227`) ولا شيء يملؤها، والعدّاد والزر معطّلان عند الصفر — فالشاشة تقرأ كعطل بينما هي تنتظر ضغطة لم يُطلب من التاجر عملها صراحةً.

### ما كان خللاً فعلاً (وأُصلح)

1. **رفض النشر كان يظهر خلف النافذة.** `publishProducts.onError` يكتب في `setError` (`ProductCatalogScreen.tsx:568-572`)، والرسالة تُرسم في جسم الكتالوج (`:1507-1518`) الذي تغطيه النافذة. فرفض `409 PRODUCT_PUBLICATION_IN_FLIGHT` أو `409 POSTS_QUOTA_INSUFFICIENT` كان يبدو كزر توقف ثم عاد بلا سبب. صار للفشل حالة مستقلة (`publishError`) تُعرض داخل النافذة (`ProductPublishModal.tsx:417-425`) وتُصفَّر عند الفتح والنجاح والإغلاق.
2. **لا تلميح عند صفر حسابات** — أُضيف سطر «اختر حسابًا واحدًا على الأقل قبل المتابعة» (`ProductPublishModal.tsx:287-296`).
3. **تكرار الاسم ثلاث مرات في المعاينة** (ملخص + عنوان البطاقة + أول سطر من `publicationText`). أُضيف `publicationPreviewBody` في `lib/catalog-card.ts` يُسقط سطر العنوان المكرر داخل المعاينة فقط؛ النص المنشور لم يُلمس. والملخص صار يظهر في الحالة المطويّة فقط.
4. **تسمية الصور متطابقة** لكل صورة؛ صارت مرقّمة «صورة 1 من 4».
5. **خطأ اكتشفه الاختبار:** «رف» كانت تبتلع أول حرف من «رفوف»، فيُحذف عنوان المنشور من النص المنشور نفسه. أُصلح في `opensWithName` (`product-publishing-logic.ts`) بفحص حدّ الكلمة على السطر الخام، وفي دالة المعاينة بالمثل.

### ما زال قراراً (لم يُنفَّذ)

- **التحديد الافتراضي للحسابات:** كل الجاهزة، أم قنوات النشر التلقائي، أم إبقاء الفراغ مع التلميح (المنفَّذ اليوم هو الثالث).
- **النص التسويقي:** لا يُولَّد أي نص اليوم. `composeProductPostBody` (`product-publishing-logic.ts:138-176`) يبني: الاسم + وصف المنتج حرفياً + السعر + التوفر، ونص واحد للقناتين، بلا افتتاحية أو دعوة أو هاشتاقات. المولّد الموجود (`routes/ai.ts:61`) غير موصول، ويستهلك وحدة `aiGenerations`. التوصية: زر اختياري داخل النافذة، مسودة قابلة للتعديل قبل النشر، لا توليد تلقائي داخل الطابور.
- **`جدولة` في النصوص:** لا جدولة فعلية — النشر يبدأ فوراً (`ProductPublishModal.tsx:158-162, 400`). تغيير المفردات قرار تحريري.
- **طول كابشن إنستغرام:** يُقصّ صامتاً عند 2200 حرفاً (`meta-publishing.ts:621,631`) — يهم إن أُضيف نص مولّد.

### التحقق

`node --test` من الجذر: 1305 اختباراً، 1262 ناجحاً، 42 فاشلاً كلها لغياب حزم (`pino, pg, sharp, express, esbuild, zod, libphonenumber-js, @tanstack/react-query, @clerk/express`). اختبارات جديدة: `lib/catalog-card.test.mjs` (4) و`product-publishing-logic.test.mjs` (10). ملفات TSX تحقّقت من تحليلها بـ`tsc --noResolve` (لا أخطاء نحوية)؛ لا `typecheck` كامل بلا `node_modules`.

---

## 10. بدء تنفيذ «نص المنتج» — المرحلة 1 (2026-12-04)

المرحلة الأولى فقط: نموذج البيانات والدوال النقية، **بلا أي تغيير في السلوك المرئي**. المنتج بلا نص معتمد يتصرف اليوم كما أمس حرفياً.

| ما نُفِّذ | الملف |
| --- | --- |
| عمودان/عمودان مساندان للنص المعتمد + قيدا سلامة (مصدر النص، ووجود النص مع مصدره) | `supabase/migrations/20261204010000_product_post_text.sql` |
| انعكاس المخطط في Drizzle مع تعليق يشرح لماذا النص على المنتج لا على وظيفة النشر | `lib/db/src/schema/products.ts` |
| `productPostText` (المعتمد وإلا التركيب)، `finalizeProductPostText` (إعادة السعر والتوفر بعد التوليد)، `validateProductPostText` (فارغ/طويل/سعر مخالف)، و`INSTAGRAM_CAPTION_LIMIT` | `lib/product-post-text.ts` |
| استهلاك النص من مُخرَج واحد في المعاينة والطابور | `routes/product-route-helpers.ts:169`، `lib/product-publishing.ts:131` |
| 8 اختبارات، منها **تثبيت النص الحرفي** لتركيب المنتج الحالي حتى لا ينزاح | `lib/product-post-text.test.mjs` |

قرارت صريحة داخل هذه المرحلة:
- `post_text` **ليس** ضمن `parseProductInput`، فحفظ المنتج العادي لا يستطيع محوه — وهذا سبب اختيار مسار مخصص للنص بدل توسيع `PUT`.
- فحص السعر لا يمنع نصاً بلا سعر (قد يكون تشويقياً)، لكنه يمنع نصاً يذكر سعراً **آخر**.
- فحص الطول يُطبَّق فقط عندما تكون إنستغرام هدفاً؛ فيسبوك يقبل أكثر بكثير.

**التالي (المرحلة 2):** مسارا `POST /social/products/:id/post-text/generate` و`PUT /social/products/:id/post-text`، وفحوص ما قبل الإدراج في مسار النشر، ثم توليد العميل (orval) وربط الواجهة.

### المرحلة 2 (نُفِّذت): المسارات والفحوص والعقد

| ما نُفِّذ | الملف |
| --- | --- |
| `POST /social/products/:id/post-text/generate` — يبني الطلب من حقائق المنتج على الخادم، يستهلك وحدة واحدة، يعيد السعر والتوفر بـ`finalizeProductPostText`، يرفض الطول أو سعراً مخالفاً، ثم **يحفظ** النص مع الموديل والمزوّد وإصدار الطلب | `routes/product-post-text.ts` |
| `PUT /social/products/:id/post-text` — نص التاجر كما كتبه (لا أسطر تُضاف نيابة عنه)، و`null` = استعادة النص التلقائي | نفسه |
| تسجيل `PRODUCT_POST_TEXT_REQUIRED/TOO_LONG/PRICE_MISMATCH` كأخطاء إجراء تاجر (409) | `lib/error-codes.ts` |
| فحص قبل الإدراج لكل منتج في مسار النشر: الطول حسب القنوات المختارة + تطابق السعر — يُصلح القصّ الصامت عند 2200 لكل النصوص | `routes/product-publishing.ts:219-236` |
| دفاع أخير في الطابور: نص غير صالح ⇒ `action_required` لا إعادة محاولة | `lib/product-publishing.ts:136-147` + `product-publishing-logic.ts:182` |
| العقد: مساران + مخططات + حقول `postText/postTextSource/postTextUpdatedAt` على `CatalogProduct`، وتوليد العميل بـorval 8.49 (إضافات فقط: 290 سطراً، بلا حذف) | `lib/api-spec/openapi.yaml`, `lib/api-*` |

بهذا اكتمل الخادم؛ المتبقي هو الواجهة (المرحلة 3): محرّر النص داخل نافذة المراجعة، زر التوليد، العدّاد، والاستعادة.

### المرحلة 3 (نُفِّذت): محرّر النص في نافذة المراجعة

| ما نُفِّذ | الملف |
| --- | --- |
| النص المعروض في النافذة صار **قابلاً للتعديل**، و**هو** ما يُنشر: التعديل يُحفظ بـ`PUT …/post-text` قبل الإدراج، فإن فشل الحفظ أُلغي النشر برسالة صريحة بدل نشر نص لا يراه التاجر | `components/products/ProductCatalogScreen.tsx`, `ProductPublishModal.tsx` |
| زر «توليد نص تسويقي» / «إعادة توليد النص» + عدّاد `length / 2200` يتحول إلى `destructive` عند التجاوز + خطأ السطر الواحد + «استعادة التلقائي» عند وجود نص محفوظ أو تعديل محلي | نفسهما |
| الغلافان `generateProductPostText` و`setProductPostText`، وإبطال `["product-catalog"]` بعد التوليد كي يطابق النص المعتمد ما يراه التاجر | `lib/product-catalog-api.ts` |
| حدّ إنستغرام انتقل إلى العميل أيضاً (`INSTAGRAM_CAPTION_LIMIT`) وحُذف `publicationPreviewBody` الذي لا مستدعي له بعد المحرّر | `lib/catalog-card.ts`, `lib/catalog-card.test.mjs` |
| إعادة حفظ نص مطابق لما هو محفوظ **لا تغيّر مصدره** (كان حفظ النص قبل النشر يقلب «توليد آلي» إلى «بقلم التاجر») | `routes/product-post-text.ts` |

قرارات صريحة في هذه المرحلة:
- حقول `postText/postTextSource/postTextUpdatedAt` **مستثناة** من `ProductInput`، فحفظ المنتج العادي لا يمحو النص — نفس مبدأ الخادم، مطبَّقاً على نوع العميل.
- التوليد لا يبدأ تلقائياً عند فتح النافذة: كل نقرة توليد = وحدة ذكاء اصطناعي، والواجهة تقول ذلك صراحةً.
- التعديل المحلي يُحفظ مقصوص الأطراف (`trim`) ومقارَناً بالنص المعتمد، فلا تُكتب طلبات `PUT` فارغة عند كل نشر.

**بهذا اكتملت المراحل الثلاث.** لم يبقَ سوى تشغيل التطبيق فعلياً (لا `node_modules` في هذه البيئة) لتأكيد السلوك على جهاز.
### التطبيق على قاعدة البيانات (2026-12-04)

طُبِّق `20261204010000_product_post_text.sql` على مشروع Supabase `MenaFlow` (`<redacted-project-ref>`). الترحيل كان **الوحيد** المعلّق: قوبلت أسماء الترحيلات في المستودع بتاريخ القاعدة فلم يبقَ غيره.

- الأعمدة الأربعة موجودة: `post_text text`, `post_text_source text`, `post_text_meta jsonb`, `post_text_updated_at timestamptz` — كلها قابلة للـ`NULL`.
- القيدان موجودان ويعملان: محاولة `post_text_source='manual'` بلا نص، ومحاولة `post_text_source='human'`، رُفضتا بـ`23514`.
- البيانات لم تُمسّ: 24 منتجاً، وصفر صفوف لها نص — أي أن الطابور يركّب النص كما كان تماماً.
- التاريخ يسجّل الترحيل برقم `20261204183945` (وقت التطبيق الفعلي)، لا برقم الملف. لذلك `supabase db push` لاحقاً سيراه ناقصاً ويعيده؛ والسكربت مكتوب ليكون آمناً للإعادة (`IF NOT EXISTS` + حرّاس الأقواس).
- انعكاس `mena_products_post_text_pair_check` أُضيف إلى مخطط Drizzle أيضاً، وإلا اعتبرته `drizzle-kit` انحرافاً وحاول حذفه.

## 11. مراجعة التغييرات (2026-12-04)

راجعتُ كل ما على الفرع مقابل `956ef6f` ملفاً ملفاً. ثلاثة أشياء كانت خطأ فعلياً، لا ذوقاً:

| ما وجدته | الخطورة | ما فعلته |
| --- | --- | --- |
| `routes/product-post-text.ts` يستدعي `and(...)` خمس مرات ولم يستوردها (استورد `eq` فقط). الملف يُحلَّل بلا شكوى، ولا اختبار يستطيع تحميله (يستورد express وقاعدة البيانات)، فالنتيجة الأولى كانت ستكون `ReferenceError: and is not defined` على أول ضغطة «توليد» أو «حفظ نص» | يمنع الميزة كلها | أُضيف الاستيراد، وأُضيف `lib/drizzle-imports-guard.test.mjs`: فحص ثابت يفشل إذا استُدعيت أي دالة من Drizzle دون استيرادها، ومعه اختبارات على الكاشف نفسه (تعليق، نص، `${…}` داخل قالب، استيراد باسم بديل). الفحص يُشعل على نسخة `9f486f4` ويصمت على الحالية |
| **التوفر لم يكن يُتحقَّق إطلاقاً**، خلافاً لمعيار القبول (السعر والتوفر يُتحقّقان قبل الحفظ وقبل النشر). نص مولَّد يقول «غير متوفر» لمنتج متوفر كان يُحفظ، و`finalizeProductPostText` كان يضيف «متوفر» بجانبه فيُنشر الوعدان معاً | ينشر معلومة مضادة للواقع | `validateProductPostText` صار يرفض أي توفر مذكور يخالف حالة المنتج، برمز جديد `PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH` (409، إجراء تاجر)، وأُضيف إلى نمط الطابور كي يصير `action_required` لا إعادة محاولة |
| `statesAvailability` كان يقرأ «غير  متوفر» (بمسافتين) أو «غير\nمتوفر» كـ«متوفر»، لأن الـlookbehind ثابت الطول لا يرى إلا مسافة واحدة | يقلب حكم التوفر | يُطبَّع الفراغ قبل الفحص، وثلاث صيغ للمسافات صارت مُختبَرة |

ملاحظات لم أغيّرها، لأنها سلوك مقصود أو قرار يخصّك:

- **وحدة الذكاء الاصطناعي تُستهلك حتى لو رُفضت المسودة** (طويلة، أو تخالف السعر/التوفر). `callMeteredAiProvider` يردّ الوحدة عند فشل المزوّد فقط، لا عند رفض مخرجاته. الرفض صار أكثر احتمالاً بعد قاعدة التوفر، فإن أردت ردّ الوحدة عند الرفض أيضاً فقل — يحتاج تعديل عقد الدالة المشتركة.
- **النبرة مثبَّتة على `promotional` في التطبيق**، والعقد يقبل أربع نبرات. الواجهة لا تعرض اختيارها بعد.
- **`INSTAGRAM_CAPTION_LIMIT` مكرّر** في `api-server` و`catalog-card` في التطبيق: لا حزمة مشتركة للثوابت بينهما، والتكرار أهون من حزمة جديدة لهذا الحد وحده.
- **فحص «قيد النشر» يرفض الطلب كله** إذا كان أحد أزواج (منتج، قناة، حساب) قيد التنفيذ، لا الأزواج المتعارضة وحدها. الرفض الكامل صريح ويقول أيها المتعارض.
- **`post_text_meta` غير مكشوف في العقد**: الخادم يحفظ الموديل والمزوّد وإصدار الطلب، لكن التطبيق لا يقرؤها. مقصود حتى توجد شاشة تحتاجها.

### بعد المراجعة: نُفِّذ البندان 1 و2 من جدول الملاحظات (2026-12-04)

**1. الوحدة تُردّ حين يُرفض النص.** `callMeteredAiProvider` صار يقبل حارساً اختيارياً ثالثاً يُنفَّذ **داخل** `try`: إن أطلق الحارس خطأً، عادت الوحدة إلى نفس `periodKey` الذي خُصمت منه ثم انتقل الخطأ. مسار نص المنشور يمرّر حارساً يفحص المسودة (الطول، السعر، التوفر) ويرمي `ProductPostTextRejected`، فيُجاب التاجر بـ409 والرسالة نفسها — بلا خصم.

لماذا حارس داخل الدالة لا استرداد من المسار: `periodKey` لا يُعرف إلا داخل `callMeteredAiProvider`؛ استردادٌ من الخارج قد يسقط في فترة فاتورة أخرى عند منتصف الشهر فيُنقص رصيد الشهر الجديد.

المسارات الستة الأخرى لا تتغيّر: المعامل اختياري، والطريق الافتراضي كما هو حرفياً.

**2. حارس انزياح لحدّ إنستغرام.** `scripts/caption-limit-guard.test.mjs` يقرأ `INSTAGRAM_CAPTION_LIMIT` من الخادم ومن التطبيق ويفشل إذا اختلفا، أو إذا اختفت التعريفة من أحدهما (حتى لا يصمت الحارس عن ملف لم يعد يقرؤه)، ومعه اختبارات على القارئ نفسه. التكرار باقٍ لأنه لا توجد حزمة مشتركة للثوابت بين الحزمتين — الحارس هو ما يجعله تكراراً لا انزياحاً.

### التوصيتان 3 و4، وما ظهر في الطريق (2026-12-04)

| ما نُفِّذ | الملف |
| --- | --- |
| رفض «قيد النشر» صار يسمّي المنتجات والقنوات: «رف الحمّام» على إنستغرام وفيسبوك، و«منظم الأدراج» على فيسبوك — بدل «هذا المنتج» عن تسعة منتجات. الدالة نفسها في المنطق النقي (`describeInFlightPublications`) لتُختبر بلا express: منتج على قناتين سطر واحد، والتكرار لا يتكرر | `lib/product-publishing-logic.ts` (+3 اختبارات)، `routes/product-publishing.ts` |
| سطر «النبرة: تسويقية من دون مبالغة · كل توليد يستهلك وحدة…» تحت المحرّر، لأن النبرة ثابتة ولا تُعرض | `ProductPublishModal.tsx` |

ثلاثة أخطاء ظهرت أثناء العمل، لا خططتُ لها:

1. **رموز الفشل كانت تُطبع خامّاً على بطاقة المنتج.** `ProductCatalogCard` كان يعرض `job.error` كما هو، فالتاجر يقرأ `PRODUCT_POST_TEXT_TOO_LONG` أو `META_ACCOUNT_NOT_CONNECTED` ويخمّن. أُضيف `publicationJobErrorLabel` (رمز معروف ⇒ جملة عربية، جملة عربية ⇒ تمرّ، رمز مجهول ⇒ يبقى ظاهراً لأن الصمت أسوأ) مع اختباراته.
2. **إشعارات الفشل لم تعرف الرموز الأربعة الجديدة**، فكان الإشعار يقول «تعذّر النشر» بلا سبب. أُضيفت أربع ترجمات في `notification-content.ts` مع اختبارين.
3. **النشر أثناء توليد جارٍ قد ينشر نصاً غير الذي في الشاشة.** الطابور يقرأ صفّ المنتج بعد ثوانٍ، وتوليد/استعادة لم تنتهِ بعد قد تغيّر الصف في تلك الفترة. صار زر النشر محجوزاً حتى تستقرّ العمليتان، ونصّه صار «جارٍ توليد نص المنشور…» أثناء التوليد بدل «جارٍ جدولة عمليات النشر» وهو ليس ما يجري.

## 12. مراجعة واجهة «مراجعة وجدولة النشر» (2026-12-04)

راجعتُ النافذة كما يراها التاجر لا كما كُتبت: من ضغطة «نشر» حتى الإشعار بعد الجدولة. تسعة أشياء كانت تعمل تقنياً وتفشل إنسانياً، أُصلحت كلها في هذه الجولة:

| ما كان يحدث | لماذا يضرّ | ما صار |
| --- | --- | --- |
| لا `KeyboardAvoidingView`. صندوق النص في أسفل النافذة | لوحة المفاتيح تغطي السطر الذي يُكتب، والنص الطويل هو الغرض من الشاشة | النافذة داخل `KeyboardAvoidingView` (padding على iOS، height على أندرويد) |
| `ScrollView` بلا `keyboardShouldPersistTaps` | أول نقرة بعد الكتابة تُغلق لوحة المفاتيح فقط، فيبدو «إعادة توليد النص» رابطاً ميتاً | `keyboardShouldPersistTaps="handled"` + `keyboardDismissMode="on-drag"` |
| المحرّر مطويّ افتراضياً، ومع منتج واحد لا يُفتح | الميزة كلها أن يراجع النص قبل النشر، والنص مخفيّ خلف سطر | يُفتح تلقائياً لمنتج واحد، ويبقى مطوياً للدفعة |
| عند فتح المعاينة يختفي اسم المنتج (كان يُعرض فقط إذا كان هناك أكثر من منتج) | تُراجع نصاً لا تعرف لأي منتج | الاسم يظهر دائماً داخل المعاينة |
| `<Text>` فارغ يُترك في ترويسة المعاينة عند التوسّع | سطر فارغ يدفع السهم عن مكانه | لا يُرسم أصلاً عند التوسّع |
| زر الجدولة داخل `ScrollView` في نهاية تسعة منتجات | الإجراء الأساسي يُبحث عنه بالتمرير | تذييل ثابت أسفل النافذة، ومعه رسالة الخطأ |
| «توليد/استعادة» يمحوان ما كتبته بلا سؤال | ضغطة زائدة تفقد فقرة، والاستعادة تحذف نصاً محفوظاً | سؤال داخل الصف نفسه (تأكيد الاستبدال / إلغاء) — بلا نافذة فوق نافذة، لأن طبقات النوافذ لا تُختبر هنا |
| لا أي تأكيد بعد الجدولة: النافذة تُغلق فقط | «تمّ» و«لم أضغط» متطابقتان | إشعار «أُضيفت عمليات النشر إلى الطابور: N منتج على M حساب» |
| «المحدد: 0» بلا مقام، وزر معطّل بلا سبب ظاهر | الرقم لا يقول كم بقي، والزر يبدو معطلاً بلا تفسير | «المحدد: N من M»، مع سطر «اختر حساباً واحداً على الأقل» |

وأُصلح انحدار أدخلتُه في الجولة السابقة: دمج التوليد في `isPending` كان يمنع إغلاق النافذة أثناء التوليد ويجعل الزر يقول «جارٍ جدولة النشر» وهو يولّد نصاً. الآن `isPending` للنشر وحده، و`textActionsPending` للتوليد والاستعادة: الجدولة تنتظرهما، والإغلاق لا.

**لم أُصلحه، وقراره لك:**

- **لا زر «إعادة المحاولة» عند فشل تحميل الحسابات** — يحتاج تمرير `refetch` من الشاشة، وهو تغيير في العقد بين الشاشتين لدالة واحدة.
- **لا اختيار نبرة** — مؤجَّل بقرار سابق.
- **العدّاد أحمر عند 2200 دائماً، حتى للنشر على فيسبوك وحده**، لأن `PUT …/post-text` يطبّق حد إنستغرام بلا معرفة القنوات. العدّاد صادق مع الخادم، لكنه يعني أن تعديل نص طويل لنشر فيسبوكي يُرفض بينما تركيبه التلقائي يُقبل. حلّه تغيير ما يقبله `PUT`، وهو قرار واجهة برمجية لا واجهة.
- **لا `maxLength` على الصندوق** — قصّ ما يكتبه التاجر صامتاً أسوأ من عدّاد أحمر ورفض صريح.
- **الدفعة الكبيرة (تسعة منتجات) ما زالت تسعة محرّرات في تمرير واحد** — الأفضل أكورديون لكل منتج، لكنه قرار تصميمي.

## 13. إعادة بناء نافذة النشر على ثلاثة أسئلة (2026-12-04)

القاعدة: **شاشة تأكيد واحدة تجيب على ثلاثة أسئلة — ماذا سيُنشر؟ أين؟ وماذا يحدث بعد الضغط؟ — وكل عنصر لا يخدم أحدها يُحذف.** نُفِّذت كاملة، وهذا ما حلّ محلّ القسم 12 حيث تعارضا.

**ما حُذف فعلاً (لا أُعيد تنسيقه):**

| المحذوف | لأنه |
| --- | --- |
| السطر «ستنشأ عملية مستقلة… المنتجات: N · إجمالي العمليات: K» | الرقم نفسه صار يُقال مرة واحدة في التذييل |
| ترويسة «معاينة محتوى المنشورات» القابلة للطي وفراغها عند التوسّع | المحرّر يُفتح لمنتج واحد، والأكورديون يحلّ محلها للدفعة |
| «مرتبط بـ N منشور سابق» | تكرار لتحذير النشر المسبق |
| سجل النشر بأربعة صفوف وزر «فتح المنشور» لكل صف | إدارة سجل لا تأكيد؛ بقي سطر واحد يسمّي القناة واليوم ومعه رابط واحد |
| زر «إلغاء» السفلي | ✕ يقوم به، والمساحة تُعطى للتذييل |
| صفوف الحسابات الكبيرة | شرائح بطول 44 ومقروءة |
| «المحدد: N من M» بجانب العنوان | دُمج مع سطر «يُنشر على» |

**ما أُضيف، وكلّه يخدم الأسئلة الثلاثة:**

- **حقائق المنتج بجانب النثر**: `priceLabel · التوفر` سطراً مستقلاً — السعر كان مدفوناً داخل النص.
- **الشرائح**: كل حساب شريحة مع أيقونة القناة، وحالة «يحتاج إعادة ربط» بأيقونة تحذير لا بلون وحده.
- **الحصة قبل الضغط**: `useGetSubscription` (نفس مفتاح شاشة الخطة، فالطلب واحد مشترك) → «المتبقي X من Y».
- **رابط «فتح السابق»** داخل سطر التكرار بدل قائمة كاملة.
- **أكورديون للدفعة**: صف لكل منتج بشارة («جاهز» / «يحتاج صورة لإنستغرام» / «النص أطول من حد إنستغرام»)، والأول مفتوح.
- **سطر واحد في التذييل** يجيب على الحجم والنتيجة معاً: «6 منشورات على حسابين» أو سبب التعطيل.
- **زر «نشر الآن»** بدل «جدولة…»، والعنوان «مراجعة النشر» مع سطر «سيبدأ النشر بعد ثوانٍ» — لا جدولة زمنية في هذا المسار.
- **«إعادة المحاولة»** عند فشل تحميل الحسابات، وحالة واحدة من أربع (خطأ/تحميل/شرائح/لا حسابات) لا اثنتان معاً.

**قرار دقة اتُّخذ أثناء التنفيذ:** قراءة الحصة **لا تُعطّل الزر إلا إذا كانت من هذه الجلسة** (`dataUpdatedAt` أحدث من 60 ثانية). رقمٌ قديم من قبل تجديد الشهر كان سيمنع تاجراً حصته متاحة. خارج نافذة الستين ثانية يُعرض سطر تحذير وتقرر الخدمة.

**الدوال النقية المستخرجة** (قابلة للاختبار بلا واجهة، وكلها في `lib/catalog-card.ts`): `publicationQuota`، `reviewProductIssue`، `previousPublications` — سبعة اختبارات في `catalog-card.test.mjs`، منها أن الحصة المجهولة تبقى مجهولة ولا تُقرأ صفراً، وأن النشر السابق على حساب آخر لا يُعدّ تكراراً.

**ما بقي خارج هذه الجولة:** حالة التقدّم داخل النافذة بعد الضغط («5 من 6 تمّ») — النافذة تُغلق ويُتابع من بطاقة المنتج. تحتاج استعلام طابور داخل النافذة، وهي إضافة لا حذف.

## 14. ما بعد الضغط: لوحة النتيجة، ورسائل الفشل، وشريط المراجعة (2026-12-04)

جولة ثانية على مسار النشر نفسه، بدأت من السؤال الثالث في القسم 13: «ماذا يحدث بعد الضغط؟» — الذي كانت نافذة التأكيد تجيبه ثم لا يجيبه شيء بعده.

**لوحة حالة النشر** كانت تطبع دائماً: «نُشر 6 · قيد التنفيذ 0 · يحتاج متابعة 0». الأرقام الثلاثة صحيحة، ولا يقول أيها الجواب. صارت سطراً واحداً بحسب الحالة: «اكتمل النشر · 6 من 6»، أو «جارٍ النشر · اكتمل 3 من 6»، أو «نُشر 4 من 6 · يحتاج متابعة 2»، أو «لم يُنشر شيء · يحتاج متابعة 3 من 3». الحساب في `publicationProgress` (دالة نقية مختبَرة)، والكلمات في المكوّن. ودفعة بلا عمليات لم تعد ترسم لوحة أصفار.

**حدّ حقيقي كان مخفياً:** خدمة إعادة المحاولة تُعيد فقط العمليات `failed`، ولا تمسّ `action_required`. فكان زر «إعادة محاولة» يُعرض لمن عنده عمليات لا تُصلحها إعادة المحاولة، أو لا يُعرض لمن يحتاجها. صار التنبيه يسمّيها ويقول الإجراء («غالباً إعادة ربط الحساب… عالج السبب ثم أعد النشر»)، والزر يبقى للفاشلة وحدها.

**قاموس أخطاء الطابور** كان يترجم 10 رموز من 41، فكانت `INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS` تصل إلى الشاشة كما هي. تُرجمت الرموز الباقية (وسائط، ربط، شبكة، نتيجة غير مؤكدة، معالجة)، وصار الرمز المجهول يُعرض داخل جملة عربية مع رمزه — يظل مفهوم الشكل ومتاحاً للدعم. ثمانية رموز «نتيجة غير مؤكدة» تشترك في جملة واحدة: راجع الحساب قبل الإعادة، لا تعيد المحاولة عمياء.

**شريط المراجعة** كان يقول «3 منتجات محددة» حتى لو كان منتجاً واحداً، ويطلب «مراجعة الحسابات والمحتوى قبل الجدولة» في مسار لا جدولة فيه. صار العدّ صحيحاً (`arabicCountPhrase`: منتج واحد محدد · منتجان محددان · 3 منتجات محددة)، والنص «راجع المحتوى والحسابات قبل النشر».

**اختيار الحسابات** كان يُمسح في كل فتح للنافذة: تاجر يتراجع لإصلاح منتج ثم يعود يجد الحسابات فارغة ويُمنع من النشر حتى يعيد اختيارها. صار الاختيار يبقى عبر الإغلاق، ويُمسح بعد نشر ناجح فقط — لأن الحسابات استُخدمت فعلاً.

**حارس ميت:** `startProductPublication` كان يعود صامتاً إذا نقصت وسائط إنستغرام؛ نافذة التأكيد تمنع ذلك الآن، لكن العودة الصامتة تبقى زراً لا يستجيب لو اختلف الاثنان يوماً. صار يكتب السبب.

**جملة التكرار** كانت تقول «سبق النشر على فيسبوك وحساب آخر»؛ العدد في السجلّ هو عدد **الحسابات** لا عدد المنشورات، فصارت تسمّي القنوات: «سبق النشر على فيسبوك وإنستغرام · 1 ديسمبر 10:05».

الحزمة: 1331 اختباراً (1288 ناجحاً، 42 فشلاً بيئياً، 1 متجاوز)؛ ثمانية اختبارات في `catalog-card.test.mjs` تغطي الحصّة والجهوزية والتكرار والتقدّم والقواميس.

## 15. النافذة لا تُغلق على الوعد: الطابور يظهر داخلها (2026-12-04)

كان مسار النشر ينتهي عند الضغط: تُقبل الدفعة (202)، تُغلق النافذة، يظهر إشعار لثوانٍ، وتظهر لوحة الحالة في مكان آخر من الشاشة. فمن أراد أن يعرف «هل نُشر؟» كان عليه أن يغادر ما فعله وينظر تحت.

صار للنافذة وجهان، والحالة صريحة (`publicationPhase`) لا مستنتجة من وجود لقطة، لأن لقطة الدفعة السابقة تبقى في الذاكرة وتفتح النافذة على الوجه الخطأ:

- **مراجعة**: كما في القسم 13 — ماذا، أين، وماذا بعد الضغط.
- **متابعة**: بعد 202 تبقى النافذة مفتوحة على الطابور نفسه: سطر تقدّم، وصف لكل عملية (المنتج · القناة · الحالة)، ورابط «فتح المنشور» لما نُشر، وجملة السبب لما فشل. الاستعلام هو نفسه استعلام لوحة الحالة (`requestKey` واحد)، فليس هناك طلب ثانٍ ولا مصدر حقيقة ثانٍ.

**الإغلاق ليس خطأً:** يمكن الإغلاق في أي لحظة («يكمل النشر في الخلفية»)، والنافذة تعيد الاختيار كما كان قبل النشر. والحالة النهائية لها زر واحد واضح: «تمّ» عند الاكتمال، أو «إعادة محاولة N» مع «إغلاق» عند وجود فاشلة.

**أخطاء إعادة المحاولة كانت تُكتب على شاشة محجوبة:** زر إعادة المحاولة موجود في النافذة وفي اللوحة تحتها، لكن رسالة الفشل كانت تُكتب في متغيّر اللوحة وحدها — أي لا يراها من ضغط من داخل النافذة. صارت تُكتب في القناة المشتركة، وتُمسح عند بدء المحاولة.

**حالة العملية صار لها قاموس واحد:** كانت مكتوبة داخل لوحة الحالة؛ نقلتُها إلى `publicationJobStatusLabel` لأن النافذة تحتاج الكلمات نفسها، والنسخة الثانية هي كيف يصير «فشل النشر» في شاشة و«تعذر» في أخرى.

الحذف: إشعار «أُضيفت عمليات النشر إلى الطابور» — صار الإثبات داخل النافذة نفسها، والإشعار فوقها ضجيج.

**حالة رابعة كانت تُقرأ خطأً:** دفعة ترجع بلا أي عملية كانت تُعرض «جارٍ النشر · اكتمل 0 من 0»، وهي ليست جارية. لها الآن جملتها: «لم تُسجَّل أي عملية لهذه الدفعة.»

الحزمة: 1332 اختباراً (1289 ناجحاً، 42 فشلاً بيئياً، 1 متجاوز).

## 16. آخر دفعة تنجو من إغلاق التطبيق (2026-12-04)

مفتاح الطابور (`requestKey`) كان حالة مكوّن. فمن نشر ستة منتجات ثم أغلق التطبيق قبل أن ينتهي الطابور، عاد إلى شاشة لا تعرف شيئاً عن دفعة قد تكون نُشرت أو فشلت — والأثر الوحيد سطر في سجل كل منتج، إن فكّر أن ينظر.

صار المفتاح يُحفظ في `AsyncStorage` (بنفس سياسة مساحة العمل النشطة ومسودة النشر المستخدمة في التطبيق)، ويُقرأ عند الإقلاع فتعود لوحة الحالة كما كانت. والمفتاح منفصل لكل مستخدم (`menaflow.last-publication:<userId>`).

**القراءة نفسها دالة نقية مختبَرة** (`parseLastPublication`): تخزين تالف، JSON غير صالح، مفتاح فارغ، تاريخ غير مقروء، أو سجلّ أقدم من **يوم** — كله يُهمَل بلا استثناء وبلا شاشة خطأ. والقاعدة الأهم: تاريخ في المستقبل يُهمَل أيضاً، لأن ساعة جهاز أُعيد ضبطها لا يجوز أن تُقيم مفتاحاً قديماً وتوجّه اللوحة إلى عمليات دفعة أخرى.

**«ماذا لو نشرت دفعة جديدة قبل أن تنتهي القراءة؟»** الكتابة تستخدم `current ?? remembered`، فالمفتاح الطازج لا يُستبدل بمفتاح محفوظ.

**الحد الزمني قرار لا تقنية:** يوم واحد يكفي ليجيب «هل نُشرت دفعة الليلة؟»، ولا يحوّل الشاشة إلى أرشيف. واللوحة تُخفى تلقائياً إذا رجع المفتاح بلا عمليات.

الحزمة: 1333 اختباراً (1290 ناجحاً، 42 فشلاً بيئياً، 1 متجاوز)؛ عشرة اختبارات في `catalog-card.test.mjs`.

## 17. قاموس «التوفر»: واحد حيث يمكن، واعتراف بحدّ حيث لا يمكن (2026-12-04)

كانت صياغة «التوفر» مكرّرة في خمسة مواضع، واثنان منها يختلفان: بطاقة المنتج تقول «التوفر غير محدد»، ونص المشاركة والمقارنة يقولان «غير محدد»، ونافذة النشر كانت لا تقول شيئاً أصلاً. صار للشاشات الثلاث (البطاقة، النافذة، مراجعة الاستخراج) دالة واحدة `productAvailabilityLabel(value, unknownLabel?)` في `lib/product-comparison.ts`: كل شاشة تمرّر صياغة الفراغ التي تناسب سياقها («التوفر غير محدد» على البطاقة، لا شيء في النافذة لأنها تحذف السطر كاملاً).

**حدّ مسجَّل لا عيب:** الوحدة نفسها تحمل نسختها الخاصة، وكذلك `product-share-export`، ولا يمكن أن تستورد الدالة المشتركة: اختباراتهما تُشغَّل عبر Node بتجريد الأنواع، وهو لا يحلّ استيراداً نسبياً بلا امتداد، وكتابة `.ts` في المسار تحتاج تغييراً في `tsconfig`. جُرِّب الاستيراد وأثبت الفشل، فبقي التكرار الموثّق أفضل من تغيير إعدادات المشروع لأجل سطرين. المسجَّل صار ثلاثة مواضع لا خمسة، ومنها الموضعان اللذان كانا يتناقضان.

## 18. الحالات الحدّية: «جاهز» كانت كذبة، والسعر الناقص كان يُكتشف بعد الضغط (2026-12-04)

مراجعة النصوص الحدّية كشفت عطباً لا نصاً: `reviewProductIssue` كانت تفحص غياب الوسائط **فقط إذا اختير إنستغرام**، وتعدّ المنتج «جاهزاً» على فيسبوك بلا صورة. لكن `productPublicationBlockers` في الخادم يشترط **الاسم والسعر والعملة والتوفر والوسائط على كل قناة**، ويعمل على كل عملية بلا استثناء. فمنتج بلا صورة وكانت وجهته صفحة فيسبوك وحدها كان يُوسم «جاهز»، ثم يفشل بعد ثانية برسالة «بيانات المنتج ناقصة».

**الإصلاح من الجذر لا من الشاشة:** الخادم يرسل أصلاً `publicationBlockers` و`publicationBlockerMessages` و`publicationBlocked` مع كل منتج، فصار الوسم يقرأ حكمه لا يخمّنه:

- شارة المنتج: «يحتاج صورة أو فيديو» أو «ناقص: السعر · العملة» (بكلمات الخادم نفسها)، ثم «النص أطول من حد إنستغرام» (قاعدة عميل، وقناة إنستغرام فقط)، ثم «جاهز».
- سطر التذييل يسمّي المنتج ونقصه قبل الضغط: ««بن»: السعر · العملة — أكمل بيانات المنتج قبل النشر. و2 منتجات أخرى كذلك.»
- شريط التحديد يقول «2 منتجات بلا بيانات مطلوبة للنشر» قبل أن يفتح التاجر مراجعة لا تنتهي إلا بالرفض.
- حارس الشاشة صار يقرأ `publicationBlocked` بدل شرط الوسائط/إنستغرام، وحُذف متغيّر `instagramMediaMissing` الذي صار ميتاً.

**السعر الغائب** لم يبقَ سطراً صامتاً: يُعرض «بلا سعر» مع شارة «ناقص: السعر» وتعطيل الزر — لا انتظاراً لرسالة الطابور.

**والتوفر المجهول** لا يُكتب في سطر الحقائق («بلا سعر · غير محدد» جملة لا يفعل بها التاجر شيئاً)؛ الشارة والتذييل يقولانه لأنهما يمنعان النشر فعلاً.

الحزمة: 1335 اختباراً (1292 ناجحاً، 42 فشلاً بيئياً، 1 متجاوز)؛ أحد عشر اختباراً في `catalog-card.test.mjs` وثلاثة في `product-comparison.test.mjs`.

---

## 19. دفعة الإغلاق الشاملة — 16 بند مراجعة (2026-12-04، فرع `arena/ca0eea5c`)

هذه الدفعة عالجت ملاحظات المراجعة الست عشرة على المستودع كاملاً (نشر، حصص، أمن، أدوات بناء، فحص، ووثائق)، وأغلقت البنود المؤجلة من §8 التي لا تحتاج تغيير معنى تجاري:

| بند التقرير | الحالة | ما تغيّر فعلاً |
| --- | --- | --- |
| P5 — تعارض GET/POST في cron | **مُغلق** | `routes/worker-tick.ts` يقبل `GET` (Vercel Cron) و`POST` مع `Cache-Control: no-store`؛ مسجّلان صراحةً ليقرأهما ماسح `route-guards.test.mjs` (الذي صار يمنع `router.route(...)`)، وموثّق `GET` في `openapi.yaml` (`runWorkerTickGet`). إضافة `vercel.json` الفعلية تبقى قرار نشر. |
| P6 — دلالة `verifiedAt` | **مُغلق** | `lib/product-validation.ts` (`resolveVerifiedAt`, `productFactsChanged`): لا ختم إلا بحالة `active` مع `verify: true` صريح أو حفظ بلا تغيير حقائق لمنتج مُتحقَّق منه مسبقاً؛ `/import-post` يُنشئ `draft` غير مُتحقَّق دائماً؛ مسار جديد `POST /api/social/products/:id/verify` في العقد والتطبيق. |
| P7 — تعديل المنشور المنشور | **مُغلق (قفل المحتوى)** | `lib/post-write-policy.ts`: `409 POST_CONTENT_LOCKED` أثناء `publishing`، و`409 PUBLISHED_CONTENT_IMMUTABLE` عند تعديل النص/الوسائط/القنوات بعد نشر أي قناة. لا يُعدَّل منشور حيّ على Meta؛ يُنشأ منشور جديد. |
| P9 — `action_required` بلا إعادة محاولة | **مُغلق** | `isProductPublicationRetryable` تسمح بإعادة المحاولة اليدوية بعد إصلاح السبب (توكن منتهٍ، صلاحية ناقصة، حد 2200…)، وتمنعها فقط في `PUBLISH_RESULT_UNCERTAIN` و`SUBSCRIPTION_LIMIT_REACHED:posts`. |
| P10 — لا تراجع تلقائي (backoff) | **مُغلق** | `isTransientMetaApiError` (429/5xx ورموز 1/2/4/17/32/613 و`INSTAGRAM_MEDIA_PROCESSING_TIMEOUT`، ولا تشمل `unknown` إطلاقاً) + حقل `transient` داخلي يُنزع قبل الحفظ؛ إعادة جدولة `30s × 2^(n-1)` حتى 3 محاولات. |
| P12 — قص نص إنستغرام بصمت | **مُغلق** | لا قص عند >2200 حرف: رفض مبكر `POST_TEXT_TOO_LONG_FOR_INSTAGRAM` في الجاهزية و`INSTAGRAM_CAPTION_TOO_LONG` في المحرك، مع ترجمة عربية في `content-utils.ts`. |
| P13 — `metadata` من العميل + نشر المسودة | **مُغلق** | قائمة سماح `pickClientPostMetadata` و`mergePostMetadata` (ومسح `instagramBody` عند تعديل `body`)؛ `/publish` يشترط `approved/scheduled/failed` (`409 POST_NOT_APPROVED`)، والتطبيق يعتمد `draft/review` أولاً. |
| P15 — وثائق تخالف الكود | **مُغلق لمسار النشر** | صُحّحت `HOW_IT_WORKS.md` §9/§14/§18، `PROJECT_STRUCTURE.md`، `PRODUCTION_DEPLOYMENT.md`، `SUPABASE_DATABASE_SETUP.md` (`--apply` لا حذف `--dry-run`)، وأُضيف `README.md` جذري و`pnpm dev`. |
| P19 — منشور نصي على فيسبوك مستحيل | **مُغلق** | الجاهزية تشترط الوسائط فقط عند استهداف إنستغرام؛ النشر التلقائي يفحص الجاهزية على القنوات المحجوزة فعلاً؛ اختبار مسار واختبار نشر تلقائي لمنشور FB نصي. |
| P3 — وحدة الحصة واستثناء الاستيراد | **جزئي + توحيد الفترة** | استيرادات `meta_import` مستثناة من مُحفِّز الحصة؛ وتوحيد `periodKey` بين SQL و`entitlements.ts` و`/api/owner` (`billing:YYYY-MM-DD` للاشتراك النشط المحدود، `YYYY-MM` للتجربة والمجاني والمنتهي) في `20261204120000_align_post_subscription_usage_period.sql`. **بقي قرار المنتج:** هل FB+IG صفّان (وحدتا حصة، كما هو اليوم) أم صف واحد متعدد القنوات. |
| P2 — منع التكرار بعد الاكتمال | **قرار منتج** | الحظر الحالي يمنع التزامن (`queued/processing` → `409 PRODUCT_PUBLICATION_IN_FLIGHT`). منع إعادة نشر منتج سبق نشره على الحساب نفسه نهائياً يحتاج قراراً تجارياً (إعادة تخزين/تصحيح سعر). |
| P8 / P11 / P16 / P17 / P18 / P20 | **مفتوحة (أولوية لاحقة)** | P8 توحيد بوابتي اتصال الحساب بين المسارين؛ P11 فحص أبعاد/صيغة إنستغرام قبل الطابور؛ P16 سياسة تحويل الحالة الصامتة؛ P17 إشعار `quota_exhausted` عند رفض مُحفِّز SQL؛ P18 توليد ثوابت SQL من `plan-catalog.ts` بدل مزامنتهما باختبار الحارس؛ P20 بقايا التخزين والنصوص. |

### إصلاحات البنية والأمن والجودة المرافقة (بنود المراجعة 1–16)

1. **حزمة التشغيل و`sharp`:** `Dockerfile` يستخدم `pnpm --filter @workspace/api-server deploy --prod` بدل نسخ `dist` وحدها؛ `scripts/runtime-bundle.test.mjs` يقلع الخادم خارج المستودع ويحمّل `sharp` الأصلية (مع دعم ثنائي pnpm 12 الأصلي).
2. **الحصص وCI الحقيقي:** `lib/test-support/pg-test-harness.mjs` + `scripts/verify-migrations.mjs` (قاعدة مؤقتة من `template0`) + خدمة `postgres:16-alpine` في CI مع `MENAFLOW_REQUIRE_PG=true` وبوابة `scripts/verify-pg-tap.mjs` التي تمنع تخطّي اختبارات PG وتثبت تشغيل ملفاتها الـ11 كلها؛ `scripts/plan-limit-guard.test.mjs` يطابق حدود SQL مع `plan-catalog.ts`. `drizzle generate` بلا أي انحراف.
3. **ثنائيات pnpm:** أُزيلت تجاوزات `"-"` التي كانت تمنع حزم المنصات الأصلية.
4. **أمن العميل والوكيل (#12):** `custom-fetch.ts` لا يرسل `authorization`/`x-workspace-id` إلا إلى `/...` نسبي أو `baseUrl` أو `location.origin` أو أصول موثوقة صراحةً عبر `setTrustedApiOrigins`. `clerkProxyMiddleware.ts` يقرأ آخر قفزة `x-forwarded-host` ويقبل فقط نطاقات `MENA_CORS_ORIGINS` (HTTPS) + `MENA_PUBLIC_MEDIA_BASE_URL` + `MENA_CLERK_PROXY_HOSTS` (503 عند فراغ القائمة، 403 لنطاق غير مسموح).
5. **لوحة المالك (#11 + خلل أثناء الاختبار):** متعقّب محاولات الدخول محدود السعة (TTL/LRU) ومهرّب `LIKE`؛ وأثناء كتابة اختبارات المكوّنات اكتُشف أن `AlertBanner` كان يستدعي `/alerts` بتوكن فارغ (401 كل 30 ثانية + تفعيل حاجب المحاولات!) فأُصلح بتمرير توكن الجلسة.
6. **`@workspace/db` والعمليات (#13/#14):** ESM أصيل بامتدادات `.ts`، وحارس مضيف القاعدة في `connection-url.ts` (Supabase في الإنتاج، loopback في التطوير)، وتحصين سكربتات التشغيل ومنع قراءة `.env2`.
7. **طلبات الذكاء الاصطناعي (#7):** Gemini يستخدم `responseMimeType` + `responseSchema` (وليس `responseFormat.text`)؛ OpenAI يستخدم `max_completion_tokens` وقواعد `temperature` الصحيحة.
8. **الفحص والاختبارات (#15):** `eslint.config.mjs` يغطي السكربتات والجوال ولوحة المالك بقواعد صحّة أساسية + `react-hooks/rules-of-hooks` + `exhaustive-deps` + سقف 3800 سطر كود للشاشات. أُصلح خلل استدعاء Hooks الشرطي في `SideNavigationMenu.tsx`، واستيراد `networkInterfaces` المفقود في `scripts/dev.js`، ومرجع `includeWhatsApp` القديم في تأثير الربط التلقائي. أُضيفت 19 اختباراً للوحة المالك (بما فيها تصيير مكوّنات React حقيقي عبر jsdom + esbuild) و5 اختبارات لـ`content-utils.ts`.
9. **تنظيف الهيكل (#16):** حُذف `@workspace/scripts` الوهمي (`hello.ts`)، وأُضيف `scripts/dev.mjs` (`pnpm dev`) و`README.md`، وصُحّحت روابط `docs/archive/`.

### التحقق النهائي

- `pnpm lint`: نظيف على كامل المستودع.
- `pnpm typecheck` (المكتبات + `api-server` + `menaflow-mobile` + `owner-console`): 0 أخطاء.
- `drizzle generate`: «No schema changes, nothing to migrate».
- `pnpm test` في بيئة بلا خادم PostgreSQL محلي: **1751 اختباراً — 1739 ناجحاً، 0 فاشل، 12 متخطّى** (11 اختباراً مربوطاً بـPG + تثبيتات `reviewed extraction fixtures` غير المُصدَّرة بعد).
- `pnpm test` مع `MENAFLOW_REQUIRE_PG=true` على خادم PostgreSQL 17.12 فعلي (UTF-8): **1751 اختباراً — 1750 ناجحاً، 0 فاشل، 1 متخطّى** (تثبيتات المراجعة غير المرتبطة بـPG فقط). كشف التشغيل الفعلي وأُصلح: (أ) `pg-test-harness.mjs` كان يستبدل `public.` دون `"public".` المقتبسة في `REFERENCES "public"."mena_whatsapp_connections"`؛ (ب) نقص `download_status`/`failure_reason` وتغليف الصادرات الشقيقة في mock تلقائي الربط؛ (ج) طوابع زمنية `now()` في اختبارات العامل تتعارض مع بوابة هدوء الألبوم (15 ثانية) ونافذة اقتراح الرد (10 ثوانٍ)؛ (د) بذور مفاتيح أجنبية و`id` الاشتراك في اختبارات الموافقة والحصة التي كانت تُتخطّى سابقاً.
- `node scripts/verify-migrations.mjs`: **56 هجرة** حرفياً على قاعدة مؤقتة (`TEMPLATE template0`) تُنشأ وتُحذف تلقائياً حتى لا تلوّث قاعدة الاختبارات في CI.
- بوابة CI (`scripts/pg-tap-reporter.mjs` + `scripts/verify-pg-tap.mjs`): تتحقق من `0 fail / 0 cancelled`، وتمنع أي `# SKIP` خاصاً بـPG، وتثبت تنفيذ ملفات PG الـ11 كلها (مع السماح بتخطّي تثبيتات المراجعة غير المرتبطة بـPG).
- `pnpm build`: ناجح بالكامل (typecheck + خادم esbuild + لوحة مالك Vite + `expo export --platform web` غير هدّام إلى `dist/`).
