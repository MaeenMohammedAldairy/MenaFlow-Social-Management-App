# كيف يعمل MenaFlow الآن — شرح تفصيلي للنظام القائم

> **التاريخ:** 2026-11-30 · **المرجع:** الكود في `main` عند `182990f`.
> كل ما هنا مُستخرج من قراءة الملفات المذكورة، لا من الوثائق السابقة. حيث يوجد فرق بين «مصمَّم» و«مكتوب»، أذكر ذلك صراحةً (§19).

---

## 1. الصورة الكبيرة

MenaFlow نظام من أربعة أجزاء تتحدث مع خادم واحد، وخادم واحد يتحدث مع ثلاث منصات خارجية:

```
                       ┌───────────────────────────┐
  تطبيق التاجر (Expo)  │                           │   Meta Graph API (فيسبوك/إنستغرام)
  ───────────────────► │                           │ ◄──────────────────────────────
  لوحة المالك (/owner) │   API Server (Express 5)  │   Evolution API v2.3.7 (واتساب غير الرسمي)
  ───────────────────► │   + 33 عاملاً خلفياً       │ ◄──────────────────────────────
                       │                           │   Gemini / OpenAI (استخراج + ردود)
  Webhooks             │                           │ ◄──────────────────────────────
  ───────────────────► │                           │   Expo Push (إشعارات)
                       └─────────────┬─────────────┘
                                     │ pg (Drizzle)
                             ┌───────▼────────┐        ┌───────────────────┐
                             │  PostgreSQL    │        │ Supabase Storage  │
                             │  (Supabase)    │        │ (وسائط واتساب)    │
                             └────────────────┘        └───────────────────┘
```

الفكرة في سطر: **التاجر يربط رقم واتساب وحساب فيسبوك/إنستغرام؛ الخادم يقرأ مجموعات المورّدين، يستخرج منها منتجات بالذكاء الاصطناعي، ينشرها على صفحاته، يردّ آلياً على زبائنه، ويحوّل رسائلهم إلى طلبات.**

---

## 2. المستودع: ما أين

المستودع pnpm workspace (`pnpm-workspace.yaml`). الحزم:

| المسار | الحزمة | ما هي |
|---|---|---|
| `artifacts/api-server` | `@workspace/api-server` | خادم Express 5 (TypeScript، 196 ملفاً، ~53 ألف سطر بلا الاختبارات). يُبنى بـesbuild إلى `dist/index.mjs` واحد (`build.mjs`). |
| `artifacts/menaflow-mobile` | `@workspace/menaflow-mobile` | تطبيق Expo Router (iOS/Android/Web) — React Native + React Query + Clerk. |
| `artifacts/owner-console` | `@workspace/owner-console` | لوحة مالك (Vite SPA) للقراءة فقط؛ يخدمها خادم الـAPI نفسه على `/owner`. |
| `lib/api-spec` | `@workspace/api-spec` | `openapi.yaml` — العقد المصدر، وأمر Orval للتوليد. |
| `lib/api-zod` | `@workspace/api-zod` | مخططات Zod مولّدة (تحقق الطلبات/الاستجابات). |
| `lib/api-client-react` | `@workspace/api-client-react` | عميل مولّد + React Query hooks + `custom-fetch.ts` (عنوان الخادم، التوكن، `x-workspace-id`). |
| `lib/db` | `@workspace/db` | مخطط Drizzle (`src/schema/*.ts`، ESM أصيل بامتدادات `.ts`) + اتصال `pg` + حارس مضيف القاعدة (`connection-url.ts`) + `schema-snapshot/` (مولّدة لبوابة CI فقط). |
| `lib/legal` | `@workspace/legal` | نصوص الخصوصية والشروط وحذف البيانات المشتركة لصفحات `/legal*`. |
| `scripts/` (الجذر) | — (ليست حزمة؛ أُزيل هيكل `@workspace/scripts/hello` الفارغ) | سكربتات تشغيل Node (`dev.mjs`، نسخ احتياطي، ترحيلات بيانات، تقارير، نفق إنستغرام) + حراسات النشر والحصص والترحيلات. |
| `supabase/migrations/` | — | **79 ملف SQL — المصدر الوحيد لتعريف قاعدة البيانات.** |
| `docs/`, `.agents/memory/` | — | وثائق وقواعد للوكلاء. |

**اتجاه التبعيات:** `mobile → api-client-react → api-zod`، `api-server → api-zod + db`، `api-spec → (يولّد) api-zod + api-client-react`. التطبيق لا يستورد `lib/db` إطلاقاً.

---

## 3. تشغيل الخادم: من `index.ts` إلى المسار

### 3.1 الإقلاع (`artifacts/api-server/src/index.ts`)
1. يقرأ `PORT` (يُرمي خطأ إن غاب) ويستمع على `0.0.0.0`.
2. عند الاستماع يستدعي `startQueuesOnceLocked()`: لا تبدأ العمال إلا بعد الاستحواذ على **قفل PostgreSQL الاستشاري** (`queue-driver-lock.ts`). النسخة التي لا تفوز بالقفل تخدم HTTP فقط دون أن تستهلك الطوابير مرتين. عند الفوز يُشغّل `startAppWorkerLoops("all")`، بما فيها عامل تنزيل الوسائط الموحد.
3. عامل `media-download` يعمل كل 3 ثوانٍ ما لم يُضبط `WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED=false`؛ متغير الحلقة القديمة `WHATSAPP_MEDIA_DOWNLOAD_INLINE_WORKER_ENABLED` لم يعد مستخدمًا ولا يوقف العامل.
4. عند `SIGTERM/SIGINT`: يوقف العمال، يغلق الخادم، يغلق اتصال القاعدة.

يوجد مدخل ثانٍ `worker.ts` (`pnpm --filter @workspace/api-server run start:worker`) يشغّل **نفس قائمة العمال** في عملية منفصلة، مع `MENA_WORKER_NAME` لاختيار عامل واحد و`MENA_WORKER_RUN_ONCE=true` لتمريرة واحدة تنتهي (لجدولة خارجية). **لا تشغّله مع الخادم معاً** — كلاهما يستهلك نفس الطوابير.

### 3.2 ترتيب الوسائط في `app.ts` (مهم — الترتيب هو السلوك)

| الترتيب | الوسيط | ما يفعله |
|---|---|---|
| 0 | `assertProductionConfiguration()` | في الإنتاج يرفض الإقلاع إن: `MENA_AUTH_DISABLED=true`، أو مفاتيح Clerk ناقصة/مختلطة، أو `ENCRYPTION_KEY` أقصر من 32، أو CORS ليس HTTPS، أو سر ويبهوك Evolution يساوي مفتاح الإدارة. |
| 1 | `trust proxy` | `MENA_TRUST_PROXY` (افتراضي 1 في الإنتاج) حتى يُحتسب `req.ip` بشكل صحيح خلف Render/Vercel. |
| 2 | `helmet()` + `pino-http` | ترويسات أمان + سجل طلبات (المعرف، الطريقة، المسار بلا استعلام). |
| 3 | Clerk proxy (`/clerk-proxy` تقريباً) | يمرّر نداءات المتصفح إلى Clerk مع حد 120/15 دقيقة لكل IP. |
| 4 | CORS | `credentials:true`؛ في الإنتاج يسمح فقط بما في `MENA_CORS_ORIGINS`. |
| 5 | `/api/healthz` `/api/readyz` | **قبل المصادقة** (انظر §13). |
| 6 | `POST /api/internal/worker-tick` | **قبل المصادقة**؛ السر `MENA_WORKER_TICK_SECRET` هو الاعتماد — باب المجدول الخارجي (§13). |
| 7 | `clerkMiddleware` | يحقن جلسة Clerk في الطلب (إلا في الوضع المحلي `MENA_AUTH_DISABLED=true` وهو مرفوض في الإنتاج). |
| 8 | حد المعدل لويبهوك Evolution | 1200/دقيقة لكل IP (مخزن `MENA_RATE_LIMIT_STORE`: PostgreSQL في الإنتاج، ذاكرة محلياً؛ فشل الاتصال يرجع `503 SERVICE_UNAVAILABLE` المغلق). |
| 9 | حد المعدل العام `/api` | 300/دقيقة لكل **مستخدم** (أو IP إن لم يكن مسجلاً)، يتخطى healthz/readyz والويبهوكين و`/owner`. |
| 10 | `/api/ai/content` | 8/دقيقة مع ترويسات `RateLimit` القياسية ورمز `429 AI_RATE_LIMITED`. |
| 11 | محللات الجسم | Meta webhook كـraw (لتوقيع `X-Hub-Signature-256`)، WhatsApp webhook كـJSON ≤1MB، ثم `express.json` عام. |
| 12 | لوحة المالك `/owner` | ملفات ثابتة من `owner-console/dist` (أو `MENA_OWNER_CONSOLE_DIST`) مع `X-Robots-Tag: noindex`؛ إن لم تُبنَ ترجع 503 برسالة تشرح الأمر. |
| 13 | حد المعدل `/api/owner` | 120/دقيقة (`ownerConsoleRateLimit` المشترك عبر PostgreSQL في الإنتاج). |
| 14 | `app.use("/api", router)` | كل مسارات الميزات (§4). |
| 15 | `apiNotFoundHandler` | 404 بصيغة JSON `{error, code}` بدل HTML Express. |
| 16 | معالج الأخطاء | 500 JSON بالعربية + `requestId`؛ حالة خاصة 413 لويبهوك واتساب. |

### 3.3 شجرة المسارات (`routes/index.ts`)

```
/api
├── /healthz /readyz                    (health.ts)
├── /internal/worker-tick               (worker-tick.ts)
├── /owner/*                            (owner.ts — لوحة المالك)
├── /plans                              (plans.ts — عام، بلا بيانات مساحة)
├── /auth/access                        (access.ts)
├── /social/*                           (social.ts, whatsapp-*.ts, meta*.ts, products*, orders.ts, account-details.ts)
├── /ai/content                         (ai.ts)
├── /posts/*                            (posts-*.ts)
├── /workspaces/*                       (workspaces.ts)
├── /onboarding/*                       (onboarding.ts)
├── /subscription                       (subscriptions.ts)
└── /notifications/*                    (push-notifications.ts)
```

---

## 4. المصادقة والمساحات: كيف يعرف الخادم «من أنت» و«أي مساحة»

**الهوية:** Clerk. `requestOwnerId(req)` يعيد معرّف مستخدم Clerk من الجلسة (وفي الوضع المحلي المعطّل، هوية مالك ثابتة من `MENA_OWNER_EMAIL`).

**المساحة:** كل طلب ميزة يمرّ بالوسيط `requireWorkspace` (`lib/workspace-middleware.ts`) الذي يستدعي `resolveWorkspaceContext` (`lib/workspace-resolution.ts`) داخل **معاملة واحدة**:

```
عضويات المستخدم في mena_workspace_members
│
├─ لا توجد عضوية  → (بعد قفل المستخدم) ينشئ مساحة جديدة «مساحة العمل»
│                   + عضوية owner + سجل onboarding   ← «الشفاء الذاتي» لمالك أول مرة
│
├─ الترويسة x-workspace-id موجودة وليس عضواً فيها → 403 WORKSPACE_ACCESS_DENIED
├─ لا ترويسة وعضويات متعددة                        → 409 WORKSPACE_SELECTION_REQUIRED
└─ (ترويسة مطابقة) أو (عضوية واحدة)                → السياق: {userId, workspaceId, workspaceName, role}
```

السياق يُخزَّن في `WeakMap` على كائن الطلب؛ المسارات تقرأه عبر `requestWorkspaceContext(req)` / `requestWorkspaceId(req)`. **كل استعلام في الخادم مقيَّد بـ`workspaceId`** — هذا هو عزل المستأجرين.

**فحوص الأدوار الموجودة فعلاً (ثلاثة فقط):**
- `requireWorkspaceOwner` — مسارات `/workspaces` الحساسة (`routes/workspaces.ts`).
- `canManageMetaConnections(role)` = `owner` فقط — ربط/فك ربط Meta (`meta-oauth.ts`، `routes/meta.ts`).
- `canWriteProducts(role)` = `owner` أو `admin` — كتابة المنتجات والاستخراج (`requireProductWriter` في `product-intake-service.ts`).

ما عدا ذلك يتحقق من **العضوية** فقط. لا يوجد حارس أدوار مركزي، ولا دعوات، ولا واجهة أعضاء — (مؤجَّلة بقرار 2026-11-22).

---

## 5. قاعدة البيانات: الخريطة

PostgreSQL على Supabase فقط (`lib/db` يرفض أي مضيف غير `*.supabase.co` / `*.pooler.supabase.com`)، عبر `pg` pool، والوصول بـDrizzle. الجداول (كلها تحمل `workspace_id` ما لم يُذكر):

| المجموعة | الجداول | الدور |
|---|---|---|
| **المساحات** | `mena_workspaces` (الاسم، نوع النشاط، الدولة، المنطقة الزمنية) · `mena_workspace_members` (role) · `mena_workspace_onboarding` · `mena_workspace_deletion_requests` · `mena_workspace_subscriptions` (الخطة، الحالة، التجربة، الفترة) · `mena_workspace_subscription_usage` (aiGenerations, postsCreated لكل periodKey) | الهوية والاشتراك |
| **واتساب** | `mena_whatsapp_connections` (instanceName، الرقم، الحالة، إعدادات المزامنة والردود) · `mena_whatsapp_groups` + `mena_whatsapp_group_jids` (المجموعات والمجتمعات) · `mena_whatsapp_group_selections` (selected, productAutoExtract, canPublish, الدور، عدد الأعضاء) · `mena_whatsapp_sync_states` (المؤشر لكل مجموعة) · `mena_whatsapp_messages` (رسائل المجموعات + حقول الألبوم) · `mena_whatsapp_message_media` (التخزين وحالة التنزيل) · `mena_whatsapp_direct_messages` (الرسائل الخاصة **مشفّرة**: remoteJid ونص) + `_media` · `mena_whatsapp_auto_reply_events` (طابور الردود) · `mena_whatsapp_opt_outs` · `mena_whatsapp_order_intakes` · `mena_whatsapp_content_associations` (ربط نص بألبوم) · `mena_webhook_idempotency` · `mena_inbound_webhook_events` (سجل تشخيص 7 أيام) | كل ما يخص واتساب |
| **Meta** | `mena_meta_connections` (pageId، **توكن مشفّر**، instagramUserId، الصلاحيات، الانتهاء) · `mena_oauth_states` · `mena_meta_inbox_items` (رسائل وتعليقات فيسبوك/إنستغرام + الرد) · `mena_meta_auto_reply_settings` · `mena_meta_auto_reply_jobs` · `mena_meta_order_intakes` · `mena_meta_webhook_subscriptions` | فيسبوك/إنستغرام |
| **المحتوى** | `posts` (العنوان، النص، القنوات، الحالة، المصدر، الوسائط، autoPublish، **publishResults لكل قناة**، scheduledAt، الخطأ) · `mena_content_settings` · `mena_content_jobs` (تحليل الرسائل القديمة) · `mena_post_activity_events` · `mena_product_posts` (ربط منتج↔منشور) | المنشورات |
| **المنتجات** | `mena_products` (sku، الاسم، الاسم المطبع، السعر، العملة، priceStatus، المواصفات، المخزون، status، verifiedAt، الوسائط) · `mena_inventory_movements` · `mena_product_extraction_suggestions` (البيانات المستخرجة، الدليل، الثقة، الحالة، productId المطابق) · `mena_product_extraction_sources` · `mena_whatsapp_product_extraction_jobs` (الحالة، المرحلة، المحاولات، الجيل، claimToken، nextRunAt) · `mena_product_publication_jobs` · `mena_product_changes` · `mena_product_change_proposals` · `mena_product_match_candidates` · `mena_product_extraction_events` | الكتالوج والاستخراج |
| **الطلبات** | `mena_orders` (الزبون، العنوان، المصدر، حقول تأكيد Meta وواتساب، الحالة، حالة التوصيل، حجز المخزون) · `mena_order_items` · `mena_order_events` · `mena_order_delivery_events` | الطلبات |
| **الإشعارات وحد المعدل** | `mena_push_notification_tokens` · `mena_push_notification_outbox` (dedupeKey، المحاولات، lease) · `mena_push_receipts` (تذاكر وإيصالات Expo) · `mena_rate_limit_counters` (مفاتيح SHA-256 لنوافذ حد المعدل) | الإشعارات وحد المعدل |

**قاعدة ذهبية:** `supabase/migrations/*.sql` هي ما يُطبَّق فعلاً. Drizzle هو «عرض» TypeScript لنفس المخطط؛ `lib/db/schema-snapshot/` مولَّغ ولا يُطبَّق على أي قاعدة، ووظيفته أن تفشل CI إذا تغيّر Drizzle دون ترحيل مطابق. **لا `drizzle-kit push` على قاعدة مشتركة.**

---

## 6. الربط بواتساب (Evolution API)

### 6.1 لماذا Evolution
واتساب الرسمي (Cloud API) **لا يقرأ المجموعات**، ومجموعات المورّدين هي قلب المنتج. لذلك يُستخدم Evolution API v2.3.7 (موصل Baileys غير الرسمي، يربط بـQR/رمز اقتران). كل هذا يحمل خطر الحظر الموثّق في دراسة الجدوى.

### 6.2 الخطوات
1. التطبيق يطلب `POST /api/social/whatsapp/connect` (`routes/social.ts`).
2. الخادم يحسب اسم مثيل **خاصاً بالمساحة**: `menaflow-<أول 12 حرفاً من sha256(workspaceId)>` (`lib/whatsapp-instance.ts`) — عزل كامل بين التجار؛ لا مثيل مشترك.
3. ينشئ المثيل في Evolution (`lib/whatsapp-evolution.ts` → `evolutionRequest`) ويبدأ جلسة واتساب برقم التاجر: يعيد **رمز اقتران** أو **QR base64** (`lib/whatsapp-pairing.ts` يقرأهما من أي شكل يستخدمه Evolution).
4. يسجّل ويبهوك Evolution على المثيل: `whatsappWebhookUrl()` (من `WHATSAPP_EVOLUTION_WEBHOOK_URL`) مع ترويسة `x-evolution-api-key` = `WHATSAPP_EVOLUTION_WEBHOOK_SECRET` (`configureWhatsAppWebhook`).
5. يكتب صفاً في `mena_whatsapp_connections` بحالة `connecting` ثم `connected` عند نجاح الجلسة.
6. التطبيق يستطلع `GET /api/social/whatsapp/connection-status` حتى تتغير الحالة (`use-whatsapp-pairing-poll.ts`).
7. التاجر يختار المجموعات: `GET /api/social/whatsapp/groups` (يبنيها `whatsapp-groups.ts` + `whatsapp-group-identity.ts` الذي يوحّد هوية المجموعة/المجتمع عبر JIDs) ثم `POST /api/social/whatsapp/group-selections` بـ`selected` و`productAutoExtract` (الافتراضي **يدوي** منذ الترحيل `20261128010000`) و`canPublish`.
8. `POST /api/social/whatsapp/sync-now` يستورد التاريخ (افتراضي 500 رسالة، أقصى 10,000) لكل مجموعة مختارة عبر `syncGroupHistory` مع `mena_whatsapp_sync_states` كمؤشر، و`WHATSAPP_SYNC_STALE_THRESHOLD_MS` = 10 دقائق لإلغاء المزامنات المعلّقة.

### 6.3 الشفاء الذاتي للويبهوك
العامل `whatsapp-webhook-self-heal` (كل 5 دقائق) يقرأ `mena_inbound_webhook_events` في نافذة 15 دقيقة؛ إن رأى إشارة رفض حديثة يعيد تسجيل الويبهوك على Evolution (بفاصل 30 دقيقة على الأقل بين محاولتين، ونافذة تحقق 15 دقيقة). معطَّل بـ`WHATSAPP_WEBHOOK_SELF_HEAL_ENABLED=false`. توجد أيضاً سياسة تنظيف المثيلات اليتيمة (`whatsapp-orphan-instance-policy.ts`).

### 6.4 ملكية الرقم
رقم هاتف واحد لا يملكه إلا اتصال واحد نشط عبر كل المساحات (`whatsapp-phone-ownership.ts` + ترحيل `20261126000000`)؛ الاشتراك مُدار في `whatsapp-sync-options.ts` (رسائل/صور/فيديو).

---

## 7. ماذا يحدث عندما تصل رسالة واتساب

`POST /api/social/whatsapp/webhook` → `processWebhookEvent` (`lib/whatsapp-sync.ts`) بالترتيب:

1. **التحقق:** ترويسة `x-evolution-api-key` تطابق السر، وإلا `REJECTED_SECRET` (يُسجَّل).
2. **التصفية:** ليس حدث رسالة → `IGNORED_EVENT`. دفعات (batch) تُفكّك إلى أحداث.
3. **تحديد المثيل والمساحة:** من `instanceName` في الحمولة → صف `mena_whatsapp_connections` → `workspaceId`.
4. **التماثل (idempotency):** `claimWebhookEvent(provider, eventKey, workspaceId)` على `mena_webhook_idempotency` — ويبهوك مكرر لا يُعالج مرتين.
5. **التفرع: رسالة خاصة أم مجموعة؟**

**(أ) رسالة مجموعة (السوق الأهم):**
- upsert في `mena_whatsapp_messages` (المجموعة، المرسل، `fromMe`، النوع، النص/التعليق، `replyToRemoteId`).
- **تجميع الألبوم:** `whatsappAlbumUpsertValues` يملأ `mediaGroupId`، العدد المتوقع، الفهرس، ومصدره؛ ولا تُقرأ الصورة الأولى الحاملة للوصف فورًا، بل تنتظر مهلة هدوء بعد آخر sibling (`WHATSAPP_ALBUM_SETTLE_MS`، افتراضي 15 ثانية) حتى تكتمل الصور قبل اعتبار المحتوى نهائيًا؛ والربط لا يتم بمهلة زمنية: الرسالة النصية المفردة تنتظر `PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS` (افتراضي 3 دقائق) لعل نصفها الثاني يصل، ثم يقرر محرّك الحزمة (`whatsapp-association-suggestions`) الاقتراح، ويُثبَّت بقرار صريح أو قبول تلقائي محصور في الردّ والألبوم غير الملتبس (`mena_whatsapp_content_associations`).
- **هوية المرسل:** تُطبَّع قبل التخزين (`whatsapp-message-sender.ts`): `…@s.whatsapp.net` و`+967…` و`phone:967…` و`…@lid` تصير كلها `phone:<digits>` أو `lid:<id>`، وسجل `mena_whatsapp_senders` يحفظ زوج LID↔phone الذي رُصد في حمولة واحدة ليعمل التطبيع على الرسائل القديمة أيضًا. الحالة التي لا يحلّها التطبيع: حمولة بلا JID للمرسل تحمل LID رقميًا في `pushName` — عندها يُسأل سجل المجموعة نفسه (`resolveWhatsAppSenderByNumericLid`) ولا يُخمَّن شيء؛ وإن كان الجواب مجهولًا بقيت الرسالة بلا هوية. **قياس 2026-12-26:** ١١٧٩ رسالة بلا `sender_id` (١٤٪)، منها **١١٦١** صار السجل يعرف LID الخاص بها اليوم و**١٢** لا يزال مجهولًا، والترحيل `20261226170000` يعيد إسناد الـ ١١٦١ بنفس قاعدة المحلّل (هاتف واحد فقط، وإلا تُترك)، وقد طُبِّق على المشروع الحيّ ٢٠٢٦-١٢-٢٧: صار لهذه الرسائل `sender_id` وبقي ١٢ بلا هوية لأن السجل لا يعرف LID الخاص بها بعد. أما الصفوف التي كانت لها هوية واسمها رقم فقط (٩٨٤ رسالة، ١٠ معرفات) فكانت النصف الثاني من العيب نفسه: الاسم لم يُراجَع بعد أن عُرفت الهوية. صار المستورد يطلب الاسم من السجل في نفس استعلام الهوية (`resolveWhatsAppSenderByNumericLidIdentity`، واسمٌ واحد غير رقمي فقط وإلا يبقى الرقم)، وأعاد الترحيل `20261226180000` تسمية الـ٩٨٤ كلها (٠ اسم غامض، ٠ تعارض مع الهاتف المخزَّن). الرقم يبقى في `sender_name` فقط حين لا يعرف السجل اسمًا، لأنه الدليل الوحيد الذي يسمح بإعادة الإسناد لاحقًا، و`updated_at` لا يُمسّ في الحالتين. وبعد الإصلاح لا يحتاج شيء يدًا: العامل `whatsapp-sender-reconciliation` يعيد السؤال على السجل نفسه كل ٦ ساعات (بحد ٥٠٠ صف، ولا يملأ إلا الفارغ ولا يغلب اسمًا حقيقيًا)، فإن تعلّم السجل LID جديدًا أُسندت رسائله في التمريرة التالية — والاثنتا عشرة الحالية لا يعرف السجل لها LID أصلًا، فتُترك. يهم هذا لأن `sameWhatsAppSender(null, …)` كاذبة بحكم التصميم: صورة بلا هوية لا تُزاوج بنصّها أبدًا. أما السجل نفسه فـ١٠٩ صفوف = ٩٤ (مرسل × مجموعة)، و١٥ منها صفّ ثانٍ بالتهجئة `lid:` لنفس الشخص في المجموعة نفسها — تكرار عرض لا تكرار هوية، لأن القراءة تُفهرس التهجئتين.
- **الوسائط:** صفوف في `mena_whatsapp_message_media` بحالة تنزيل معلّقة → العامل `media-download` (كل 3 ثوانٍ) ينزّل من Evolution، يخزّن في **Supabase Storage** (الدلو `SUPABASE_STORAGE_BUCKET`) أو القرص المحلي كبديل، ويحسب sha256، ثم `media-thumbnails` (كل 5 ثوانٍ) يولّد مصغّرات بـ`sharp`. فشل التنزيل له سياسة إعادة محاولة وانتهاء صلاحية (`whatsapp-media-expiry-policy.ts`).
- **الاستخراج:** إن كانت المجموعة `productAutoExtract=true` → العامل `product-extraction-queue` (كل دقيقة) ينشئ وظائف استخراج عبر `autoQueueWhatsAppProductExtractions`؛ وإلا يبقى **يدوياً** (التاجر يطلب من شاشة المصادر: `POST /api/social/products/extract-whatsapp` أو لمجموعة/رسالة محددة).
- **لا مسار قديم:** التحويل التلقائي لرسائل المجموعات إلى منشورات (`whatsapp-marketing*.ts` + `/posts/process-whatsapp-backlog` + `/posts/from-message`) **أُزيل في 2026-11-30** — كان معطّلاً افتراضياً ولا تستدعيه الشاشات، ومع ذلك كان يكتب صفاً في `mena_content_jobs` لكل رسالة مجموعة بلا عامل يستهلكه. الطريق الوحيد من رسالة مجموعة إلى منشور هو: استخراج → مراجعة → منتج → نشر.

**(ب) رسالة خاصة (DM):**
- upsert في `mena_whatsapp_direct_messages` مع **تشفير** `remoteJid` والنص (نفس AES-256-GCM المستخدم لتوكنات Meta) و`senderName` وعمر انتهاء (يُنظّفها عامل الاحتفاظ كل دقيقة).
- وسائط DM في `mena_whatsapp_direct_message_media` بنفس منطق التنزيل.
- **قرار الرد الآلي (خط أنابيب «افهم → أنشئ → تحقق → صحّح → قرّر»):** `shouldQueueWhatsAppAutoReply` (`whatsapp-auto-reply-policy.ts`): هل الردود مفعّلة لهذا الاتصال؟ هل المرسل ليس أنا؟ هل هو ضمن نافذة العمر (افتراضي 12 ساعة)؟ هل تجاوز حد الساعة (12)؟ هل العميل ألغى الاشتراك (`mena_whatsapp_opt_outs`)؟ إن نعم → صف في `mena_whatsapp_auto_reply_events` بطابور (والتزامن على الرسالة الواحدة يمنعه فهرس `mena_whatsapp_auto_reply_events_message_key` + `onConflictDoNothing`، فدفعة رسائل من نفس العميل تقلّص إلى صف واحد لكل رسالة، والأقدم يُسقطه فحص «الأحدث سبق» قبل التوليد وقبل الإرسال). قبل الإرسال تُعاد نفس الفحوصات (الأحدث سبق والحد الساعي) لحظة ما قبل التسليم. عند التوليد تُمرَّر البيانات الخاصة المُراقَبة (`redactWhatsAppPrivateData`، بما فيها الأرقام العربية والإنجليزية وروابط `wa.me` وJIDs والإيميلات) إلى نموذج AI فقط بشكل منزوع، وبعد التوليد تُفحص كل حقيقة مقابل الكتالوج المعتمد أو أرقام تعليمات التاجر (`verifyAutoReplyFacts`)؛ إن فشل الفحص تُتاح **تمريرة تصحيح ذاتي واحدة** يرى فيها النموذج الانتهاك بالضبط (`buildAutoReplyCorrectionPrompt`)؛ إن استمرت المخالفة **لا يُرسل شيء**: تُسجَّل الواقعة `failed` برمز `AUTO_REPLY_FACTS_UNVERIFIED` ويُخزَّن الاقتراح المرفوض كسطر `outbound` فاشل في سجل المحادثة (بمفتاح تعارض `providerMessageId` مختلف عن رسالة العميل، وإلا أسقطه `onConflictDoNothing` الصامت) يظهر للتاجر كـ«اقتراح رد آلي» — يضغط «استخدم هذا الاقتراح» ليعدّله ويرسله بنفسه. حد الإرسال الفعلي هو `truncateAutoReplyText` (2000 حرف) بلا إسقاط للرد. عند الحجب (withheld) يُرسل إشعار دفع للتاجر `auto_reply_draft` («رد يحتاج اعتمادك»، حد تنبيه واحد لكل محادثة في الساعة، `dedupeKey = auto_reply_draft:<channel>:<conversation>:<hourBucket>`) يفتح الوارد مباشرة. يمكن تعطيل تمريرة التصحيح الذاتي دون نشر عبر متغير البيئة `MENA_AUTO_REPLY_SELF_CORRECTION=false` (فيرجع السلوك إلى الحجب المباشر). ويسجَّل قرار الخط لكل واقعة في عمود `auto_reply_decision` (`grounded|corrected|clarification|withheld`) — يقرأه مالك المنصة في «الردود الآلية» في وحدة التحكم (ترحيل `20261211031130_auto_reply_decision.sql`).
- **استخراج الطلب:** `processWhatsAppOrderIntake` — إن كانت المحادثة في وضع أخذ طلب، يُحدّث `mena_whatsapp_order_intakes` (الحقول الناقصة `awaitingField`) وعند الاكتمال يُنشئ `mena_orders`.

**(ج) التسجيل:** كل نتيجة (`RECEIVED`, `STORED`, `DUPLICATE`, `REJECTED_SECRET`…) تُسجَّل في `mena_inbound_webhook_events` (بدون نص الرسائل) — وهذا ما تعرضه شاشة «تشخيص التسليم» في التطبيق (`inbound-diagnostics.ts`).

---

## 8. استخراج المنتجات بالذكاء الاصطناعي (الميزة المميزة)

### 8.1 دورة حياة الوظيفة (`product-extraction-lifecycle.ts`)
الحالات في `mena_whatsapp_product_extraction_jobs.status`: `pending → processing → waiting_media → waiting_association → review | complete | failed` (مع `deadLetterAt`). كل حالة تجيب سؤالاً واحداً: **من ينظر إلى هذا الصف تالياً؟** حالة بلا «تالٍ» تُعتبر خطأً في الاختبارات. الانتظار **لا يستهلك محاولة** (`refundsAttemptForStatus`) حتى لا تُستنزف وظيفة ما بسبب صور بطيئة.

### 8.2 الحجز الآمن بين العمال
- حجز الصف: `FOR UPDATE SKIP LOCKED` + `claimToken` + `requestGeneration` (كل كتابة لاحقة مشروطة بنفس التوكن — `whatsapp-product-job-claim.ts`).
- حجز المجموعة: `claimWhatsAppProductGroupExtraction` يقفل رسائل الحزمة بترتيب ثابت في معاملة قصيرة ويختار **مستدعياً واحداً للنموذج** بين حزم متداخلة؛ الآخر يعود `pending` بعد 5 ثوانٍ. لا أقفال أثناء نداء AI.

### 8.3 المعالجة (`processProductExtractionJob` في `whatsapp-product-extraction.ts` → `product-extraction.ts`)
1. تجمع رسائل الحزمة (نص + تعليقات) ومصادرها (`mena_product_extraction_sources`).
2. **الصور اختيارية** (`PRODUCT_VISION_EXTRACTION_ENABLED`): `product-vision-extraction.ts` يختار حتى 3 صور، يعيد ترميزها إلى 1024px، ويقرأها من التخزين. النص والصور يذهبان في **طلب واحد** للنموذج (لا طلبان متعارضان). أي منتج قُرئ من صورة **لا يُنشر تلقائياً أبداً** — مراجعة بشرية إجبارية.
3. نداء واحد مُقاس (`metered-ai-provider.ts`): Gemini افتراضياً (`gemini-2.5-flash`) أو OpenAI (`gpt-4o-mini`)، مع تراجع بين المزودين (`ai-provider-fallback.ts`)، ونماذج مخصصة للاستخراج إن حُددت. فحص الحصة قبل النداء (`extraction-quota-policy.ts`) — تجاوز خطة المساحة يوقف الطابور مؤقتاً.
4. `normalizeProductExtractionResponse` يحوّل خرج النموذج إلى مرشّحين: الاسم، السعر، **العملة** (قاعدة «اقرأ العملة بجوار الرقم»)، `priceStatus` (سعر صريح/غير مذكور/نطاق)، المواصفات، التوفر، **الدليل** (اقتباس من الرسالة)، الثقة، `rulesetVersion`/`promptVersion`.
5. **المطابقة** مع منتج موجود (`mena_product_match_candidates`: استراتيجية ونقطة وأسباب) — نفس المنتج من مورّد آخر = اقتراح تحديث لا منتج جديد.
6. الكتابة في `mena_product_extraction_suggestions` + أحداث في `mena_product_extraction_events`.

### 8.4 المراجعة البشرية (`routes/product-extractions.ts`)
| المسار | ما يفعله |
|---|---|
| `GET /social/products/whatsapp-extractions` | قائمة الاقتراحات (مع حالات «بانتظار قرار»، «بانتظار وسائط»…) |
| `POST …/:id/review` | فتح المحرر: تعديل الحقول، اختيار العملة، **تحديد الوسائط بدقة** (حتى 20) |
| `POST …/:id/create-draft` | إنشاء `mena_products` (مسودة أو نشط) + ربط الوسائط |
| `POST …/:id/dismiss` / `restore` | رفض / استرجاع |
| `POST …/:id/reprocess` | إعادة الاستخراج (جيل جديد) |
| `POST …/:id/propose-update` → `POST /social/products/change-proposals/:id/decide` | اقتراح تحديث منتج موجود ثم قبول/رفض |
| `GET /social/products/extraction-metrics` | مقاييس الاستخراج |

القاعدة: **يدوياً أولاً** — لا يُنشأ منتج ولا يُنشر شيء دون قرار بشري، والاقتراح الذي يعطله الربط أو تعارض التاريخ ينتظر (`waiting_association`) بدل السكوت.

**تعارض لا يُحلّ بالتخمين، ولا يُترك للأبد.** حين تتعارض صور الحزمة (`WHATSAPP_BUNDLE_MODEL_CONFLICT`، `…_SEPARATE_OFFERS`، `…_CATEGORY_CONFLICT`…) تبقى الوظيفة `waiting_association` ولا يُستهلك رصيد الذكاء الاصطناعي — الحسم ليس من عمل الآلة. لكن الانتظار بلا نهاية يعني عرضاً لم يُسجَّل قط: ١٠٤ وظائف بقيت في هذه الحالة منذ ٢٠٢٦-١٢-٠٩. لذلك بعد **مهلة المراجعة نفسها** (٤٨ ساعة، `whatsapp-association-fallback.ts`) تُقرأ الحزمة من **نصها غير المتنازع عليه وحده**: رسالة واحدة — رسالة الطلب نفسها إن كان لها نص، وإلا النص الوحيد في الحزمة — وتُستثنى الصور استثناءً صريحاً مسمّى (`associationExcludedMessageIds` في سياق الحدث). لا يُختار نصفٌ من الحزمة أبداً، ولا يُقرأ شيء إن لم يوجد نص غير متنازع عليه (نصّان بلا رسالة طلب = انتظار)، ويبقى سؤال الربط مفتوحاً في بطاقة المراجعة كما هو. السبب المسجَّل `RECORDED_ASSOCIATION_PENDING` — «سُجِّل العرض من نصِّه وحده، ولم تُقرأ الصور لأنها بانتظار قرارك» — لا `RECORDED_MEDIA_PARTIAL`: لم تفقد صورة، بل لم تُقرأ بقرار منّا. تعارض **تاريخ** اقتراحين على الحزمة (`WHATSAPP_BUNDLE_HISTORY_CONFLICT`) خارج هذا الاستثناء: قراره دمج منتجات، لا صور.

---

## 9. المنشورات: الإنشاء والاعتماد والجدولة والنشر

### 9.1 الحالات (7)
`draft` → `review` (بانتظار المراجعة) → `approved` (معتمد، بانتظار النشر/الجدولة) → `scheduled` (له `scheduledAt` مستقبلي) → `publishing` → `published` أو `failed`.
العميل يستطيع ضبط `draft/review/scheduled` فقط (`normalizeClientSettableStatus` في `posts-domain.ts`)؛ `approved` عبر مسار الاعتماد، و`published/publishing` **لا يمكن تزويرهما من العميل إطلاقاً**.

### 9.2 الإنشاء والتعديل (`routes/posts-write.ts` + `lib/post-write-policy.ts`)
`POST /api/posts` (مخطط `CreatePostBody` من `api-zod`): القنوات `facebook`/`instagram` فقط (أي `whatsapp` → 400)؛ `scheduled` بلا موعد مستقبلي → 422 برسالة واضحة (لا تهدئة صامتة إلى مسودة). فحص الحصة (`postsCreated` مقابل الخطة) قبل الحفظ. **`PATCH /api/posts/:id`** للتعديل (وليس PUT). `GET /api/posts` (قائمة/صفحة/`known-ids`/`events`/`report-summary`).
- **قائمة سماح لـ`metadata`:** `pickClientPostMetadata` لا تقبل من العميل إلا `aiGenerated`, `aiProvider`, `aiModel`, `aiGeneratedAt`, `instagramBody`؛ وتُدمج عبر `mergePostMetadata` مع تنظيف المفاتيح المحذوفة. تعديل `body` يمسح `instagramBody` القديم حتى لا يُنشر نص إنستغرام مخصّص قديم.
- **قفل المحتوى بعد النشر:** منشور بحالة `publishing` يُرفض تعديل محتواه بـ`409 POST_CONTENT_LOCKED`؛ ومنشور نُشر على قناة واحدة على الأقل (`hasPublishedChannel`) يُرفض تعديل نصه/وسائطه/قنواته بـ`409 PUBLISHED_CONTENT_IMMUTABLE` (التعديلات غير المحتوية كالتسمية/الجدولة تبقى متاحة حيث يسمح المسار). تغيير المحتوى يقتضي منشوراً جديداً.

### 9.3 الجاهزية قبل النشر (`lib/post-readiness.ts`)
نفس القواعد التي ترفضها Meta لاحقاً، تُقال قبلها:
- النص مطلوب (`POST_TEXT_REQUIRED`).
- **إنستغرام يتطلب صورة أو فيديو فقط عندما يكون إنستغرام ضمن القنوات المستهدفة** (`INSTAGRAM_MEDIA_REQUIRED`)؛ **منشور نصي بلا وسائط صالح على فيسبوك وحده**.
- JPEG مطلوب لصور إنستغرام (`INSTAGRAM_IMAGE_JPEG_REQUIRED`)، وألبوم إنستغرام 2–10 عناصر (`INSTAGRAM_CAROUSEL_REQUIRES_2_TO_10_ITEMS`).
- حد نص إنستغرام **2200 حرف بلا قص صامت**: الجاهزية ترفض بـ`POST_TEXT_TOO_LONG_FOR_INSTAGRAM`، ومحرك النشر يرفض بـ`INSTAGRAM_CAPTION_TOO_LONG`.
- `postReadinessIssueForRow` تُستخدم في الاعتماد والجدولة والنشر اليدوي والتلقائي — وفي النشر التلقائي تُفحص ضد **القنوات الفعلية المحجوزة** (تقاطع قنوات المنشور مع إعداد النشر التلقائي)، فمنشور FB+IG نصي يُنشر تلقائياً على فيسبوك إذا كان إنستغرام غير مفعّل في الإعداد.

### 9.4 الاعتماد والنشر التلقائي
الاعتماد (`approved`) ينشر فوراً فقط إذا كانت `mena_content_settings.autoPublishEnabled=true` للقنوات المحددة؛ وإلا يبقى «معتمد — بانتظار النشر». التطبيق يملك «اعتمد وتابع» و«اعتمد الجاهزة (N)» (تسلسلي، يتوقف عند أول فشل، ويُظهر سبب الفشل ولا يخفيه) — في `ContentScreen` مع منطق `isPostReadyToApprove` في `lib/content-utils.ts`.

### 9.5 النشر الفعلي (`lib/meta-publishing.ts` + `routes/posts-publishing.ts`)
`POST /api/posts/:id/publish` مع `channels`:
- **يشترط حالة `approved` أو `scheduled` أو `failed`** (`canManuallyPublishStatus`): محاولة نشر `draft` أو `review` مباشرة تُرفض بـ`409 POST_NOT_APPROVED` قبل الحجز، والتطبيق يعتمدها أولاً ثم ينشرها. القناة المنشورة سابقاً تُرفض بـ409؛ والتطبيق يفتح الحوار على القنوات الفاشلة فقط.
- ثم `publishPostToMeta`:
  - **فيسبوك:** يرفع الصور (حتى 10، JPEG/PNG — `selectFacebookPhotoMedia`) ثم ينشر على الصفحة (ألبوم أو صورة واحدة أو فيديو MP4 واحد أو **نص بلا وسائط**)، ويقرأ الـpermalink.
  - **إنستغرام:** ينشئ «حاوية» نشر، ينتظر جاهزيتها (`waitForInstagramContainer`)، ثم ينشر. الوسائط يجب أن تكون **قابلة للجلب علناً** بواسطة Meta → روابط موقّعة من `MENA_PUBLIC_MEDIA_BASE_URL` (`/social/products/public-media/:id` و`/social/whatsapp/public-media/:id`)؛ محلياً يحتاج نفقاً (`pnpm dev:instagram` عبر cloudflared).
- كل قناة تكتب `publishResults[channel] = {status, postId, permalink}` وحدثاً في `mena_post_activity_events`. التوكن يُفكّ تشفيره عند الطلب ويُعاد تشفيره عند الاستخدام (`meta-token-crypto.ts`: AES-256-GCM، `IV:tag:ciphertext`، مفتاح من `ENCRYPTION_KEY`، ودوران عبر `ENCRYPTION_KEY_PREVIOUS`).
- الفشل في أي قناة → `markPostPublishFailed` (نقطة واحدة في `posts-domain.ts`) تكتب الحالة **و** تضع إشعار «فشل نشر منشور» (§12). `POST /api/posts/:id/verify-facebook` للتحقق اللاحق من حالة النشر.

### 9.6 الجدولة (`lib/scheduled-posts.ts`)
عامل كل 15 ثانية: يحجز المنشورات `scheduled` التي حان وقتها (`SKIP LOCKED`، دفعة 10)، يقلبها إلى `publishing`، ثم ينشرها بنفس `publishPostToMeta` — «لا يخترع وجهات».

### 9.7 مراجعة المنتج (`verifiedAt`) ونشر منتج مباشرة
- **`verifiedAt` تعني مراجعة بشرية صريحة** (`lib/product-validation.ts` → `resolveVerifiedAt`): `POST`/`PUT /social/products` لا تختم `verifiedAt` إلا إذا كانت الحالة `active` **و** (`verify: true` صراحةً مع بقاء الحقائق، أو حفظ منتج `active` مُتحقَّق منه مسبقاً دون تغيير أي حقل حقيقة: الاسم/السعر/العملة/التوفر/الوصف/الوسائط). أي تغيير في الحقائق يصفّر `verifiedAt`. `POST /social/products/import-post` ينشئ دائماً `draft` بلا ختم. وللاعتماد الصريح مسار **`POST /api/social/products/:id/verify`** (`verifyCatalogProduct`).
- `POST /api/social/products/publish` (منتجات × أهداف `{channel, accountId}`) يفحص الحصة مسبقاً (`409 POSTS_QUOTA_INSUFFICIENT`) ويرفض الأزواج الجارية (`409 PRODUCT_PUBLICATION_IN_FLIGHT`)، ثم يُدرج في `mena_product_publication_jobs` → عامل `product-publication` يؤلّف النص (`composeProductPostBody`)، ينشئ صف `mena_posts` لكل هدف (فيسبوك + إنستغرام = صفّان = وحدتا حصة حالياً)، وينشر بنفس المسار؛ `permalink` يُحفظ.
- **التراجع التلقائي (backoff):** أخطاء Meta العابرة (429/5xx، رموز 1/2/4/17/32/613، أو `INSTAGRAM_MEDIA_PROCESSING_TIMEOUT` — وأبداً `unknown` غير المؤكد) تُعاد إلى `queued` بتأخير `30s × 2^(attempt-1)` حتى 3 محاولات (`isTransientMetaApiError` / `isProductPublicationRetryable`). أخطاء `action_required` (انتهاء توكن، نقص صلاحية، حد 2200…) يمكن إعادة محاولتها يدوياً عبر `/publish-jobs/retry` بعد الإصلاح، باستثناء `PUBLISH_RESULT_UNCERTAIN` و`SUBSCRIPTION_LIMIT_REACHED:posts` حمايةً من التكرار.

---

## 10. وارد Meta (فيسبوك/إنستغرام): الرسائل والتعليقات والردود

1. **الربط:** `GET /api/social/meta/connect` يبدأ OAuth بحالة عشوائية مخزّنة (`mena_oauth_states`، `stateHash`) → `GET /api/social/meta/callback` يستقبل الكود، يطلب توكن طويل العمر، يجلب الصفحات وحساب إنستغرام، **يشفّر التوكن**، ويخزّن `mena_meta_connections` (الصلاحيات الممنوحة، الانتهاء). النطاق المطلوب يتضمن `instagram_content_publish`. ربط/فك الربط **للمالك فقط**.
2. **الويبهوك:** `GET /api/social/meta/webhook` للتحقق (`hub.verify_token` = `MENA_META_WEBHOOK_VERIFY_TOKEN`)، و`POST` يستقبل raw JSON ويتحقق من `X-Hub-Signature-256` (`meta-webhook.ts`) ثم يفكّ رسائل فيسبوك/مسنجر ورسائل وتعليقات إنستغرام (`meta-inbound-ingestion.ts`).
3. **التخزين:** `mena_meta_inbox_items` (المنصة، النوع message/comment، conversationId، الممثل، النص).
4. **الرد الآلي (خط أنابيب «افهم → أنشئ → تحقق → صحّح → قرّر»):** حسب `mena_meta_auto_reply_settings` (لكل منصة ونوع: مفعّل؟ اللغة، النبرة، تعليمات). **التفعيل يتطلب اختبارًا بنفس الإعدادات** — عمود `auto_reply_tested_hash` (ترحيل `20261207231249_meta_auto_reply_tested_hash.sql`، مُطبّق مع احتساب هاش للوضع المفعّل وقت الترحيـل) يجدّد sha256 لثلاثية (language, tone, instructions) عبر زر الاختبار. الطابور `mena_meta_auto_reply_jobs` → عامل `meta-auto-replies` (3 ثوانٍ): يحجز بعقد (lease)، يبني سياق المحادثة، **ويفهم التابعية** («سعره؟»، «ارسلها») عبر خطوة فهم صارمة بالتسجيل (`attemptAutoReplyFollowUpUnderstanding`) — أي تعثر فيها يرجع للمسار العادي. ثم نداء AI واحد، وبعده **فحص حتمي للحقائق** (`auto-reply-verification.ts`): أي سعر/كمية/توفر غير مطابق للكتالوج المعتمد (أو لأرقام تعليمات التاجر) يبدأ **تمريرة تصحيح ذاتي واحدة** يرى فيها النموذج الانتهاك بالضبط؛ إن نجح يُرسل الرد، وإلا **لا يُرسل شيء**: يُحفظ الرد المرفوض على العنصر (`metadata.autoReplyDraft`) وتظهره بطاقة «اقتراح رد آلي — يحتاج اعتمادك» في المحادثة، ويعتمده التاجر بزر «إرسال الاقتراح» أو يعدّله أو يتجاهله (`POST .../draft/dismiss`). **ولا يُحجب شيء قبل أي نداء AI** (`redactWhatsAppPrivateData`/`redactPrivateDataTurns`، تدعم الأرقام العربية والإنجليزية)، يرسل عبر Graph API، ويسجّل `replyText/replyStatus`. عند الحجب يُرسل تنبيه دفع `auto_reply_draft` («رد يحتاج اعتمادك»، تنبيه واحد لكل محادثة في الساعة). يمكن تعطيل تمريرة التصحيح الذاتي عبر `MENA_AUTO_REPLY_SELF_CORRECTION=false`. حد 12/ساعة لكل محادثة يُفحص مرة قبل التوليد ومرة أخرى لحظة ما قبل الإرسال، وحماية من «آلي يرد على آلي». ويسجَّل قرار الخط (`grounded|corrected|clarification|withheld`) في عمود `auto_reply_decision` (ترحيل `20261211031130_auto_reply_decision.sql`) ويعرضه مالك المنصة في «الردود الآلية».
5. **الطلبات:** `meta-order-intake.ts` يدير `mena_meta_order_intakes` (الحقول الناقصة، المنتج، الكمية، الاسم، الهاتف، العنوان، وقت التوصيل) وعند الاكتمال ينشئ `mena_orders`؛ عامل `meta-order-confirmations` يرسل رسالة التأكيد عبر طابور (`meta-order-confirmation-queue.ts`) مع سياسة `order-confirmation-policy.ts`.
6. **الاشتراكات:** عامل `meta-webhook-subscriptions` (كل دقيقة، فقط عند وجود `MENA_META_WEBHOOK_VERIFY_TOKEN`) يسجّل/يجدد حقول الويبهوك لكل صفحة في `mena_meta_webhook_subscriptions` — وإلا «Meta نادت ولم نسمع».
7. **الواجهة:** تبويب «الوارد» في التطبيق (`MetaInboxScreen`) + رد يدوي `POST /api/social/meta-inbox/items/:id/reply` + إعدادات `GET/POST /api/social/meta-auto-replies`.

---

## 11. الطلبات

`GET /api/social/orders/summary` · `GET/POST /api/social/orders` · `PATCH /api/social/orders/:id/status` · `PATCH /api/social/orders/:id/delivery`. كل طلب له `orderNumber` و`clientRequestId` (تماثل) وعناصر، وأحداث حالة وتوصيل، وحجز مخزون (`inventoryReserved` + `mena_inventory_movements`)، وحقلان لتأكيد Meta وتأكيد واتساب (كل واحد بطابوره: `meta-order-confirmations` و`whatsapp-order-confirmations`). المصدر يُسجَّل (`sourcePlatform`, `sourceMetaInboxItemId`, `sourceWhatsAppInstanceName`).

---

## 12. الإشعارات (Expo Push)

```
حدث (فشل نشر · منتج يحتاج قراراً · طلب جديد · رسالة)
   → notification-content.ts يؤلّف عنواناً ونصاً ومسار شاشة
   → mena_push_notification_outbox (dedupeKey = workspace+eventType+نوع الموضوع+معرّف+الساعة)
   → عامل push-notifications (3 ثوانٍ) → Expo Push API (expo-push-client.ts)
   → إلى كل mena_push_notification_tokens لأعضاء المساحة (لا يوجد recipientUserId في أي مرسل)
   → تسجيل التذاكر في mena_push_receipts ثم عامل push-receipts (دقيقة) يفحص الإيصالات ويعطّل الأجهزة غير المسجّلة (`DeviceNotRegistered`) مع احترام `429 Retry-After`
   → التطبيق يقبل إذن `PROVISIONAL` على iOS ويعيد تسجيل التوكن عند كل إطلاق (لتحديث `last_seen_at` وإعادة تفعيل الرموز المعطّلة) ويفتح المسار إن كان في ALLOWED_ALERT_ROUTES (lib/alert-routes.ts)
```
بدون `EXPO_PUSH_ACCESS_TOKEN`: `isPushDeliveryConfigured()` = false → لا يعمل عاملا الإشعارات والإيصالات **ولا تُدرَج إشعارات أصلاً** (لا تراكم صامت). الاحتفاظ 14 يوماً، 5 محاولات، و90 يوماً لتنبيهات الحصة لأن مفتاحها يدلّ على فترة الفوترة لا على وقت محدّد.

---

## 13. العمال الخلفية: التسعة والعشرون

كلها تعمل داخل عملية الـAPI افتراضياً (`app-workers.ts`)، بنمط موحّد: حلقة `setInterval` → `runWorkerPass` → قفل/حجز → معالجة → تسجيل (لقطات تُقرأ في `/readyz`). `backgroundWorkerSnapshots()` يعرض `lastRunFinishedAt` و`consecutiveErrors` و`stale`.

| العامل | كل | يعمل عندما | الوظيفة |
|---|---|---|---|
| `whatsapp-webhook-inbox` | 2 ث | دائماً | تصريف ويبهوك واتساب المستلم بمتانة من `mena_whatsapp_webhook_inbox` |
| `whatsapp-webhook-inbox-retention` | 15 د | دائماً | تنظيف صفوف صندوق ويبهوك واتساب المنتهية |
| `scheduled-posts` | 15 ث | `SCHEDULED_POSTS_WORKER_ENABLED≠false` | نشر المنشورات المستحقة |
| `post-metrics` | 5 د | `POST_METRICS_WORKER_ENABLED≠false` | تحديث مقاييس تفاعل المنشورات من Meta |
| `approved-posts` | 5 ث | `APPROVED_POSTS_WORKER_ENABLED≠false` | النشر التلقائي للمنشورات المعتمدة |
| `post-publish-recovery` | دقيقة | `POST_PUBLISH_RECOVERY_WORKER_ENABLED≠false` | استعادة المنشورات العالقة في `publishing` |
| `product-publication` | 3 ث | `PRODUCT_PUBLICATION_WORKER_ENABLED≠false` | نشر المنتجات |
| `workspace-deletion` | ساعة | `WORKSPACE_DELETION_WORKER_ENABLED≠false` | مسح المساحات التي انقضت مهلتها (30 يوماً) وإلغاء اشتراكات Meta عبر `Authorization: Bearer` |
| `auto-reply-recovery` | دقيقة | دائماً | تعليم الردود المعلّقة «غير معروفة» بعد انتهاء العقد |
| `whatsapp-direct-message-retention` | دقيقة | دائماً | حذف رسائل DM المنتهية |
| `whatsapp-sender-reconciliation` | 6 ساعات | `WHATSAPP_SENDER_RECONCILIATION_WORKER_ENABLED≠false` | إسناد الرسائل التي بقي اسمها LID رقميًا من سجل المجموعة (كل ٦ ساعات، بحد ٥٠٠ صف، ولا يخمّن) |
| `inbound-webhook-retention` | ساعة | دائماً | حذف سجل التسليم الأقدم من 7 أيام |
| `meta-auto-replies` | 3 ث | `META_AUTO_REPLY_WORKER_ENABLED≠false` | توليد وإرسال ردود Meta |
| `meta-order-confirmations` | 3 ث | دائماً | رسائل تأكيد الطلبات على Meta |
| `whatsapp-auto-replies` | ثانية | `WHATSAPP_AUTO_REPLY_WORKER_ENABLED≠false` | ردود واتساب الآلية |
| `whatsapp-webhook-self-heal` | 5 دقائق | `WHATSAPP_WEBHOOK_SELF_HEAL_ENABLED≠false` | إعادة تسجيل ويبهوك Evolution |
| `whatsapp-order-confirmations` | ثانية | دائماً | تأكيدات الطلبات على واتساب |
| `meta-webhook-subscriptions` | دقيقة | يوجد verify token | اشتراكات ويبهوك Meta |
| `product-extraction` | 3 ث | `WHATSAPP_PRODUCT_EXTRACTION_WORKER_ENABLED≠false` | معالجة وظائف الاستخراج |
| `product-extraction-media-relink` | دقيقة | `WHATSAPP_PRODUCT_EXTRACTION_WORKER_ENABLED≠false` | إعادة ربط وسائط الوظائف المكتملة |
| `product-extraction-queue` | دقيقة | `WHATSAPP_PRODUCT_AUTOQUEUE_WORKER_ENABLED≠false` | الإنشاء التلقائي لوظائف الاستخراج للمجموعات المفعّلة |
| `media-download` | 3 ث | `WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED≠false` | تنزيل وسائط واتساب |
| `media-thumbnails` | 5 ث | `WHATSAPP_MEDIA_THUMBNAIL_WORKER_ENABLED≠false` | المصغّرات |
| `order-buyer-notifications` | 10 ث | `ORDER_BUYER_NOTIFICATIONS_WORKER_ENABLED≠false` | إشعارات المشتري بالطلبات |
| `whatsapp-media-retention` | 6 س | `WHATSAPP_MEDIA_RETENTION_WORKER_ENABLED≠false` | تنظيف وسائط واتساب المنتهية |
| `push-notifications` | 3 ث | مفعّل **و** يوجد توكن Expo | تسليم الإشعارات |
| `push-receipts` | دقيقة | مفعّل **و** يوجد توكن Expo | فحص إيصالات Expo Push دفعة واحدة وتعطيل الأجهزة غير الصالحة |
| `push-token-retention` | 6 س | `PUSH_NOTIFICATION_WORKER_ENABLED≠false` | تنظيف رموز الأجهزة غير النشطة (`pruneStalePushTokens`) |
| `push-notification-retention` | ساعة | مفعّل **و** يوجد توكن Expo | تنظيف الصادر (14 يوماً / 90 يوماً للحصة) وإيصالات Expo المستقرة/المنتهية |
| `rate-limit-retention` | ساعة | `MENA_RATE_LIMIT_STORE=postgres` | حذف عدادات `mena_rate_limit_counters` المنتهية |

**`/api/readyz`** يعيد حالة كل عامل + `staleWorkers` (بلا نص `lastError`: الفحص مجهول، ونص Drizzle يسمّي الجداول والأعمدة؛ اللقطة الكاملة في `GET|POST /api/internal/worker-diagnostics` خلف سرّ العمال). **`POST /api/internal/worker-tick`** يمرّ مرة واحدة على نفس القائمة بميزانية `MENA_WORKER_TICK_BUDGET_MS` — الحل لبيئات serverless التي تتجمد بين الطلبات (حادثة 27 نوفمبر: 4 صفوف وسائط و13 وظيفة استخراج كانت تنتظر «دقّة» لم تأتِ).

---

## 14. الاشتراكات والخطط والحصص

`lib/plan-catalog.ts` هو المرجع المشترك مع ثوابت المُحفِّز في SQL (يراقب تطابقهما `scripts/plan-limit-guard.test.mjs`): `free` **غير محدود** (منشورات وAI وقنوات — الرمز `UNLIMITED_PLAN_LIMIT` = 2000000000) · `starter` «الأساسية» 9$ (100/100/3) · `growth` «النمو» 29$ (500/500/3). `mena_workspace_subscriptions` يحمل الحالة والتجربة والفترة؛ `mena_workspace_subscription_usage` يعدّ الاستهلاك لكل `periodKey` بقاعدة واحدة في TypeScript وفي مُحفِّز PostgreSQL (`20261204120000_align_post_subscription_usage_period.sql`) وفي تجميع `/api/owner`: اشتراك `active` غير منتهٍ بحدَّي فترة → `billing:YYYY-MM-DD` (بداية الفترة UTC)، وتجربة `trialing` غير منتهية (7 أيام على خطة النمو عند إنشاء مساحة العمل) → حدود النمو تحت مفتاح شهر UTC `YYYY-MM`، وما عدا ذلك (مجاني/متأخر/ملغى/منتهٍ/بلا حدود) → حدود الخطة الفعلية أو المجاني تحت `YYYY-MM`. استيرادات Meta (`meta_import`) لا تستهلك حصة المنشورات. `entitlements.ts`/`subscription-denial.ts` تحسم الرفض برسالة مفهومة. `GET /api/subscription` و`/api/plans` (عام). **لا يوجد مزوّد دفع موصول** (العمودان `paymentProvider`/`providerSubscriptionId` موجودان فارغين)، ولا تفعيل يدوي من لوحة المالك حتى الآن.

---

## 15. تطبيق الجوال

### 15.1 البنية
Expo Router (`app/`)، React Native، React Query، خط Cairo، `expo-image`، `lucide-react` للأيقونات. الجذر `app/_layout.tsx`: يهيّئ React Query، SafeArea، الخطوط، **Clerk** (`@clerk/expo`) أو الوضع المحلي المعطّل (`EXPO_PUBLIC_AUTH_DISABLED`)، ثم يضبط عميل الـAPI: `setBaseUrl(EXPO_PUBLIC_DOMAIN)`، `setAuthTokenGetter(...)` (توكن جلسة Clerk)، `setWorkspaceIdGetter(...)` (من `WorkspaceContext`) — فيُرفق `x-workspace-id` تلقائياً مع كل طلب (`custom-fetch.ts`). حارس onboarding و`SetupProblemScreen` وشريط «غير متصل».

### 15.2 الشاشات
| المسار | ما فيها |
|---|---|
| `(auth)/sign-in` `sign-up` `privacy` `terms` | دخول Clerk + صفحات قانونية (**قوالب** — §19) |
| `(tabs)/index` الرئيسية | بطاقة الحالة، حالة الاتصالات، آخر الوارد، ملخص الطلبات، الكتالوج، آخر المنشورات (استطلاع دوري `POLL_*_MS`) |
| `(tabs)/products` | كتالوج المنتجات + **بطاقات مراجعة الاستخراج** + محرّر المنتج/المراجعة (`components/products/*`) |
| `(tabs)/content` | قائمة المنشورات بفلاتر، شريط «جاهز للاعتماد · تبقّى N» و«اعتمد وتابع»، إنشاء/تعديل، حوارات النشر (`components/content/*`) |
| `(tabs)/inbox` | وارد Meta (فيسبوك/إنستغرام) + محادثات واتساب الخاصة (`inbox/whatsapp`, `inbox/[conversationId]`) وإعدادات الردود (`inbox/reply-settings`) |
| `(tabs)/more/*` | `sources` (الربط، المزامنة، تشخيص التسليم، مجموعات) · `accounts` (صفحات Meta) · `channels` · `orders` · `reports` · `settings` |
| `compose` `product-catalog` `publishing-settings` `whatsapp-setup` `setup` `connect-accounts` `activities` `account/[platform]` `oauth/meta` (deep link) `sso-callback` (Clerk) | شاشات مسار |

الواجهة تجلب عبر hooks مولّدة (`getProductCatalog`, `getMetaInbox`, `getOrderSummary`…) + أغلفة في `lib/*-api.ts`. منطق العرض النقي في `lib/*.ts` مع اختبارات (حالات المنشور، تسميات التشخيص، صيغ عربية…). الويب مدعوم (`+html.tsx`) و`expo export --platform web` يُبنى في CI.

---

## 16. لوحة المالك (`/owner`)
Vite SPA من أربع صفحات: **Overview** (توزيع الخطط، حالة الاشتراكات، القنوات المتصلة، الوارد 24 ساعة، الطلبات، الردود الآلية 24 ساعة، وصحة الإشعارات/إيصالات Expo Push) · **Workers** (صحة العمال من اللقطات) · **AutoReplies** (لكل قناة: أعداد الحالة، أكثر الرموز، «بانتظار الاعتماد» للمسوّدات المسحوبة، وشريط «قرار خط المعالجة» — من أول محاولة / صُحّح ذاتيًا / طلب توضيح — يُقرأ من `auto_reply_decision` ويختفي قبل ترحيله) · **Workspaces** (قائمة + تفاصيل: الاشتراك، الاستخدام، الأعضاء، واتساب، Meta). الصفحة HTML عامة بلا فهرسة، وكل رقم خلفها يتطلب إما `MENA_OWNER_CONSOLE_TOKEN` (مفتاح ثابت ≥24 حرفاً، مع مهرّب `LIKE` في البحث ومتعقّب محاولات دخول محدود السعة TTL/LRU في `owner-console.ts`) أو جلسة Clerk لمستخدم في `MENA_OWNER_USER_IDS`. لافتة التنبيهات (`AlertBanner`) تُمرَّر لها توكن الجلسة نفسه. **للقراءة فقط** — لا تفعيل اشتراكات ولا إجراءات.

---

## 17. mockup-sandbox — **مُزال**
كان تطبيق Vite مستقلاً للنماذج التفاعلية منشوراً على Vercel. أُزيل في 2026-11-30 لأن كل ميزة كانت تُبنى مرتين وأجزاء من المعاينات لم تصل التطبيق أبداً. التصميم يُراجع الآن في التطبيق الحقيقي على جهاز.

---

## 18. السكربتات و CI والتكوين

**سكربتات جذرية:** `migrate-whatsapp-albums.js` · `migrate-workspaces.mjs` · `whatsapp-group-identity-migration.mjs` · `report-whatsapp-album-post-candidates.js` · `preview-whatsapp-media-recovery.js` · `export-product-review-fixtures.mjs` · `dev-instagram-tunnel.mjs` — **ترحيلات بيانات** لا مخطط. وفي `api-server/scripts/`: نقل الوسائط إلى Supabase.

**CI (`.github/workflows/ci.yml`):** خدمة `postgres:16-alpine` → تثبيت مقفل → `lint` (يشمل الخادم والسكربتات والجوال ولوحة المالك مع `react-hooks`) → **بوابة انحراف المخطط** (إعادة توليد لقطة Drizzle وأي فرق = فشل) → **بوابة انحراف العقد** (إعادة توليد Orval وأي فرق = فشل) → تطبيق كل الترحيلات على قاعدة صفرية (`scripts/verify-migrations.mjs`) → `pnpm test` مع `MENAFLOW_REQUIRE_PG=true` وبوابة `verify-pg-tap.mjs` تمنع تخطّي اختبارات PostgreSQL وتثبت تشغيل ملفاتها الـ18 → `typecheck` → بناء الخادم → `expo export` للويب. إضافة إلى CodeQL وDependabot.

**أهم متغيرات `.env`** (القالب `.env.example`):
- قاعدة: `DATABASE_URL` (Supabase فقط)، `SUPABASE_URL/SERVICE_ROLE_KEY/STORAGE_BUCKET`.
- خادم: `PORT`, `NODE_ENV`, `MENA_TRUST_PROXY`, `MENA_CORS_ORIGINS`, `MENA_CLERK_PROXY_HOSTS` (نطاقات إضافية مسموحة لوكيل Clerk، مغلق افتراضياً 503/403)، `MENA_RATE_LIMIT_STORE` (`postgres` افتراضياً في الإنتاج، `memory` محلياً)، `MENA_WORKER_TICK_SECRET` / `CRON_SECRET` (مسار `GET`/`POST /api/internal/worker-tick`).
- مصادقة: `MENA_AUTH_DISABLED` (تطوير فقط)، `MENA_OWNER_EMAIL`، `CLERK_*`.
- تشفير: `ENCRYPTION_KEY` (≥32)، `ENCRYPTION_KEY_PREVIOUS` (دوران).
- Meta: `FACEBOOK_APP_ID/SECRET`, `META_GRAPH_VERSION=v26.0`, `MENA_FACEBOOK_REDIRECT_URI`, `MENA_FACEBOOK_WEB_ORIGINS`, `MENA_META_WEBHOOK_VERIFY_TOKEN`.
- Evolution: `WHATSAPP_EVOLUTION_BASE_URL/API_KEY` (يشترط `https:` خارجياً في الإنتاج ويسمح بـ`http:` محلياً أو لمضيف Compose الداخلي `evolution`)، `WHATSAPP_EVOLUTION_WEBHOOK_SECRET` (مختلف عن مفتاح الإدارة)، `WHATSAPP_EVOLUTION_WEBHOOK_URL`، إعدادات الشفاء الذاتي، مهل الألبوم.
- الوسائط العلنية: `MENA_PUBLIC_MEDIA_BASE_URL`.
- AI: `GEMINI_API_KEY/GEMINI_MODEL`, `OPENAI_API_KEY/OPENAI_MODEL`, `PRODUCT_VISION_EXTRACTION_ENABLED`, نماذج الاستخراج.
- الإشعارات: `EXPO_PUSH_ACCESS_TOKEN`.
- مفاتيح العمال: كل عامل له `*_WORKER_ENABLED`.
- التطبيق: `EXPO_PUBLIC_DOMAIN`, `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`, `EXPO_PUBLIC_AUTH_DISABLED`.

---

## 19. ما هو معطّل أو غير موصول — بصراحة

| البند | الحالة |
|---|---|
| التحويل التلقائي لرسائل المجموعات إلى منشورات | **مُزال** (2026-11-30) — كان معطَّلاً وميتاً؛ جدول `mena_content_jobs` بلا كاتب أو قارئ الآن، يُسقَط بترحيل لاحق. |
| الاستخراج التلقائي من المجموعات | **يدوي أولاً**؛ التلقائي لكل مجموعة عبر `productAutoExtract` + عامل `product-extraction-queue`. |
| تحليل الصور في الاستخراج | اختياري (`PRODUCT_VISION_EXTRACTION_ENABLED`) وينتج دائماً مراجعة بشرية. |
| الإشعارات على جهاز فعلي | تحتاج `EXPO_PUSH_ACCESS_TOKEN` + رمز جهاز مسجّل + بناء EAS/جهاز فعلي. |
| الدفع والاشتراكات | لا مزوّد؛ التفعيل اليدوي موجود في لوحة المالك (`POST /owner/workspaces/:id/subscription`)، و`POST /api/subscription/plan` يرفض بدء فترة مدفوعة جديدة بـ`402` ما لم يضبط المشغّل `MENA_ENABLE_SELF_SERVICE_PAID_PLANS` (دفع خارج التطبيق). الخطط والحصص تُقرأ وتُطبَّق دائماً. |
| الأدوار والأعضاء | 3 نقاط حراسة فقط؛ لا دعوات/إدارة أعضاء/سجل تدقيق. |
| نشر إنستغرام لإنتاج حقيقي | يحتاج Meta App Review + توثيق النشاط (خارج الكود). |
| الصفحات القانونية | قوالب (`LegalDocumentScreen.tsx`). |
| تحليلات المنصات (insights) | لا يوجد endpoint؛ لا أرقام أداء تُعرض. |
| النشر إلى TikTok/Snapchat | غير موجود. |
| بيئة الإنتاج | توجد `Dockerfile` و`compose.yml` للتشغيل الذاتي؛ لا IaC سحابي مُدار داخل المستودع، و`eas.json` فيه بناء `preview` (APK) فقط. |
| مراقبة الأخطاء | لا Sentry؛ `/readyz` فقط. |
| تخزين الوسائط | Supabase Storage في الإنتاج (الإقلاع يرفض التشغيل بدونه)، وقرص محلي في التطوير فقط (BUG-009 مغلقة). |
|بوابة انحراف المخطط | باتجاه واحد (Drizzle→ترحيل)؛ لا تقارن بقاعدة حيّة. |

---

## 20. رحلة كاملة من الطرف إلى الطرف (مثال)

1. التاجر يسجّل عبر Clerk في التطبيق → أول طلب ينشئ مساحة وعضوية owner تلقائياً.
2. `sources` → يربط واتساب (QR) → مثيل `menaflow-abc…` → يختار 3 مجموعات مورّدين ويفعّل `productAutoExtract` على واحدة.
3. المورّد يرسل 8 صور وأسعاراً في المجموعة → ويبهوك → `mena_whatsapp_messages` (ألبوم) → `media-download` ينزّل إلى Storage → `product-extraction-queue` ينشئ وظيفة.
4. `product-extraction` يستدعي النموذج بالصور والنص → اقتراح «فستان كتان — 85 ر.س — 12/كرتون» في `mena_product_extraction_suggestions`.
5. التاجر يفتح `products` → يرى البطاقة → يعدّل السعر إلى 120 → `create-draft` → `mena_products` نشط.
6. `content` → ينشئ منشوراً من المنتج أو `POST /social/products/publish` → `posts` بحالة `review` → يعتمد → (إن كان النشر التلقائي مفعّلاً) `publishPostToMeta` → فيسبوك نُشر، إنستغرام فشل (PNG) → `publishResults` + إشعار «فشل نشر منشور» → التاجر يفتح الحوار على إنستغرام فقط → يعيد → نُشر.
7. زبون يعلّق على فيسبوك «السعر؟» → ويبهوك Meta → `mena_meta_inbox_items` → `meta-auto-replies` يردّ بالسعر → الزبون يرسل اسماً وعنواناً → `meta-order-intake` ينشئ `mena_orders` → `meta-order-confirmations` يرسل التأكيد.
8. التاجر في `orders` يرى الطلب، يغيّر الحالة، يحدّث التوصيل → أحداث + حجز مخزون → إشعار.
9. مساءً: `reports`/الرئيسية تعرض ما نُشر وما طُلب؛ لوحة المالك تعرض للمالك الأعلى أرقام كل المساحات والعمال.
