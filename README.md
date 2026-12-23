# MenaFlow — منصة إدارة التجارة والمحادثات الاجتماعية

MenaFlow هو مساحة عمل عربية للتجّار تجمع **كتالوج المنتجات، استخراج المنتجات من رسائل واتساب، الردود الآلية بالذكاء الاصطناعي على واتساب/فيسبوك/إنستغرام، إدارة الطلبات، وإنشاء المنشورات ومراجعتها وجدولتها ونشرها على Meta** — بواجهة عربية RTL للجوال والويب، وخادم Express خلفي، وقاعدة PostgreSQL مُدارة على Supabase.

## البنية المختصرة

مستودع `pnpm` workspace واحد:

| المسار | الحزمة | الدور |
| --- | --- | --- |
| `artifacts/api-server` | `@workspace/api-server` | خادم Express 5 (TypeScript → حزمة `dist/index.mjs` بـesbuild)، مصادقة Clerk، العمال الخلفية خلف قفل PostgreSQL استشاري، وخدمة `/owner` |
| `artifacts/menaflow-mobile` | `@workspace/menaflow-mobile` | تطبيق Expo Router (iOS / Android / Web) + React Query + Clerk |
| `artifacts/owner-console` | `@workspace/owner-console` | لوحة مالك المشروع للقراءة فقط (Vite SPA) على `/owner` |
| `lib/api-spec` | `@workspace/api-spec` | `openapi.yaml` — العقد المصدر + أمر توليد Orval |
| `lib/api-zod` | `@workspace/api-zod` | مخططات Zod المولّدة للطلبات والاستجابات |
| `lib/api-client-react` | `@workspace/api-client-react` | عميل HTTP مولّد + React Query + تقييد إرسال التوكن حسب الأصل (`custom-fetch.ts`) |
| `lib/db` | `@workspace/db` | مخطط Drizzle (ESM أصيل) + اتصال `pg` + حارس مضيف قاعدة البيانات |
| `lib/legal` | `@workspace/legal` | نصوص الخصوصية والشروط وحذف البيانات لصفحات `/legal*` |
| `supabase/migrations/` | — | ترحيلات SQL المتتبّعة — المصدر الوحيد لتعريف قاعدة البيانات |
| `scripts/` | — | تشغيل محلي (`dev.mjs`)، نسخ احتياطي واستعادة، ترحيلات بيانات، وحراسات النشر والحصص والعقود |

اتجاه التبعيات: `mobile → api-client-react → api-zod`، و`api-server → api-zod + db + legal`. التطبيق لا يستورد `lib/db` إطلاقاً.

التفاصيل الكاملة في [`docs/PROJECT_STRUCTURE.md`](docs/PROJECT_STRUCTURE.md) والشرح المعماري في [`docs/HOW_IT_WORKS.md`](docs/HOW_IT_WORKS.md).

## المتطلبات

- **Node.js 22.15+ أو 24** (CI وصورة Docker تستخدم Node 24؛ يلزم `process.loadEnvFile` و`module.registerHooks`).
- **pnpm 12.8.1** عبر Corepack (`packageManager` مثبّت في `package.json`؛ سكربت `preinstall` يرفض `npm`/`yarn`).
- **Supabase PostgreSQL + Storage** للتشغيل الحقيقي: في الإنتاج يقبل `lib/db` مضيفي `*.supabase.co` و`*.pooler.supabase.com` فقط (وفي التطوير يسمح بـ`localhost`/`127.0.0.1`).
- اختياري محلياً: **PostgreSQL 16** محلي لتشغيل اختبارات التكامل `*.postgres.test.mjs`، و**cloudflared** لنفق وسائط إنستغرام (`pnpm dev:instagram`)، و**Evolution API** لجسر واتساب.

## البدء السريع (تطوير محلي)

```sh
corepack enable
corepack prepare pnpm@12.8.1 --activate
pnpm install --frozen-lockfile

cp .env.example .env
# املأ على الأقل: DATABASE_URL, PORT=5000, ENCRYPTION_KEY (≥32 حرفاً)،
# وإذا كانت DATABASE_URL تشير إلى PostgreSQL محلي غير *.supabase.co فأضف MENA_ALLOW_LOCAL_DB=true محلياً فقط،
# ومفاتيح Clerk أو فعّل MENA_AUTH_DISABLED=true و EXPO_PUBLIC_AUTH_DISABLED=true محلياً فقط.

pnpm dev            # خادم API + خادم Expo معاً (إيقاف واحد بـCtrl+C يوقف الاثنين)
pnpm dev -- --api     # خادم API فقط
pnpm dev -- --mobile  # تطبيق Expo فقط
```

> **قاعدة البيانات:** طبّق ترحيلات `supabase/migrations/` على مشروع Supabase قبل أول تشغيل — راجع [`docs/SUPABASE_DATABASE_SETUP.md`](docs/SUPABASE_DATABASE_SETUP.md). لا يشغّل الخادم DDL تلقائياً عند الإقلاع.

## أوامر الجودة والبناء

```sh
pnpm lint       # ESLint على الخادم والمكتبات والسكربتات والجوال ولوحة المالك (تشمل react-hooks)
pnpm typecheck  # tsc --build للمكتبات ثم tsc --noEmit لكل حزمة في artifacts/*
pnpm test       # كل اختبارات node:test (وحدة، مسارات، مكوّنات jsdom، حراسات نشر، وتكامل PG)
pnpm build      # typecheck ثم بناء الخادم + لوحة المالك + تصدير Expo للويب إلى dist/ (غير هدّام)
pnpm verify     # lint + typecheck + test (بدون PostgreSQL) — البوابة المحلية قبل الدفع
pnpm verify:ci  # lint + الترحيلات + test:ci + فحص الأنواع وبناء التطبيقات
pnpm test:ci    # اختبارات إلزامية لقاعدة البيانات والاستعادة مع فحص تقرير TAP
pnpm test:pg   # الاختبارات مع MENAFLOW_REQUIRE_PG=true (تتطلب MENAFLOW_TEST_DATABASE_URL)
```

يتطلب `pnpm verify:ci` قاعدة اختبار محلية وأدوات PostgreSQL الموضحة أدناه. عند فشل الاختبارات يُطبع مسار مجلد مؤقت يحتوي على `results.tap` و`files.log`. يبقى توليد العقود ولقطة المخطط وبناء صورة Docker منفصلاً عن هذا الأمر. يحدد `.nvmrc` إصدار Node المستخدم في CI.

دليل التشغيل: [استعادة النشر على Meta](docs/PUBLISHING_RECOVERY.md).

### اختبارات PostgreSQL الحقيقية

اختبارات `*.postgres.test.mjs` ومُحفِّز الحصص وألبومات واتساب تتصل بقاعدة فعلية عبر `artifacts/api-server/src/lib/test-support/pg-test-harness.mjs`:

- محلياً: تقرأ `MENAFLOW_TEST_DATABASE_URL` (أو `WHATSAPP_TEST_DATABASE_URL`) الموجّهة إلى خادم PostgreSQL محلي مثل `postgresql://postgres:postgres@127.0.0.1:5432/menaflow_test`، أو `MENAFLOW_TEST_PG_SOCKET=/run/postgresql` لمقبس Unix محلي؛ وتُتخطّى اختبارات PG بوضوح إن لم يُضبط أيٌّ منها. (`DATABASE_URL` الإنتاجية لا تُستخدم للاختبارات عمداً.)
- لمنع التخطي الصامت محلياً: `MENAFLOW_REQUIRE_PG=true pnpm test` (يفشل عند غياب قاعدة PG بدل التخطي).
- للتحقق من أن كل ترحيلات `supabase/migrations/` تنطبق حرفياً بالترتيب على قاعدة صفرية، ينشئ السكربت قاعدة مؤقتة `menaflow_migrations_<pid>` من `template0` ثم يحذفها عند الانتهاء (لا يلمس قاعدة الاختبار نفسها):
  ```sh
  MENAFLOW_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/menaflow_test node scripts/verify-migrations.mjs
  ```
- في CI (`postgres:16-alpine`) يُفرض `MENAFLOW_REQUIRE_PG=true`، ويفحص `scripts/verify-pg-tap.mjs` مخرجات TAP وسجل الملفات المنفّذة: يفشل الـworkflow إن فشل أي اختبار، أو تُخطّي أي اختبار PG، أو لم يعمل أيٌّ من ملفات اختبارات PostgreSQL التي يكتشفها السكربت.
- لتجربة النسخ الاحتياطي والاستعادة محليًا، اضبط `MENAFLOW_TEST_DATABASE_URL` لخادم اختبار محلي يسمح بإنشاء قواعد مؤقتة، ووفّر `pg_dump` و`pg_restore` و`psql` بإصدار متوافق مع الخادم. شغّل `MENAFLOW_REQUIRE_BACKUP_DRILL=true node --test scripts/db-backup-restore-drill.test.mjs` لرفض تخطّي التجربة كما في CI.

### توليد العقود والمخططات (لا تُعدَّل المخرجات يدوياً)

```sh
pnpm --filter @workspace/api-spec run codegen   # يعيد توليد lib/api-zod و lib/api-client-react
pnpm --filter @workspace/db run generate         # تحديث لقطة Drizzle من تعريفات المخطط؛ يتحقق verify-migrations.mjs من الترحيلات مقابل اللقطة
```

كلا الأمرين بوابة `git diff --exit-code` في CI.

## النشر إلى الإنتاج

- **Docker Compose:** `cp .env.production.example .env` ثم `docker compose up -d --build` يشغّل `api` (مبنياً من `Dockerfile` متعدد المراحل مع `pnpm deploy --prod` الذي يحمل `sharp` الأصلية) و`evolution`، بينما تبقى القاعدة والوسائط على Supabase.
- **العمال الخلفية:** داخل عملية الـAPI خلف قفل استشاري افتراضياً، أو خارجياً عبر `GET`/`POST /api/internal/worker-tick` (Vercel Cron يرسل `GET` بـ`CRON_SECRET`؛ المجدولات الخارجية تستخدم `MENA_WORKER_TICK_SECRET`) أو `start:worker`.
- **إغلاق افتراضي في الإنتاج:** يرفض الإقلاع عند غياب التخزين الكائني أو مفاتيح Clerk أو `ENCRYPTION_KEY` أو أسرار Evolution؛ ويرفض وكيل Clerk الطلبات من نطاقات غير مدرجة (`MENA_CORS_ORIGINS` / `MENA_PUBLIC_MEDIA_BASE_URL` / `MENA_CLERK_PROXY_HOSTS`).

الدليل التشغيلي الكامل (النسخ الاحتياطي والاستعادة، تدوير المفاتيح، فحوص الجاهزية `/healthz` و`/readyz`): [`docs/PRODUCTION_DEPLOYMENT.md`](docs/PRODUCTION_DEPLOYMENT.md).

## دليل الوثائق

| الوثيقة | المحتوى |
| --- | --- |
| [`docs/HOW_IT_WORKS.md`](docs/HOW_IT_WORKS.md) | شرح معماري شامل بالعربية: من الإقلاع إلى الطوابير والحصص والنشر والردود الآلية |
| [`docs/PROJECT_STRUCTURE.md`](docs/PROJECT_STRUCTURE.md) | حدود الحزم، نقاط الدخول، سياسة البيئة، وأوامر البناء والاختبار |
| [`docs/TESTING.md`](docs/TESTING.md) | كيف تُشغَّل الاختبارات، الأنماط الثلاثة، وبوابات منع الانحدار |
| [`docs/SUPABASE_DATABASE_SETUP.md`](docs/SUPABASE_DATABASE_SETUP.md) | تهيئة Supabase والترحيلات ونقل وسائط واتساب (`--apply`) |
| [`docs/PRODUCTION_DEPLOYMENT.md`](docs/PRODUCTION_DEPLOYMENT.md) | تشغيل الإنتاج، Docker Compose، العمال، Clerk proxy، النسخ الاحتياطي |
| [`docs/OWNER_CONSOLE.md`](docs/OWNER_CONSOLE.md) | لوحة المالك الداخلية: التفعيل، التفعيل اليدوي للخطط، وتنبيهات الويبهوك |
| [`docs/SUBSCRIPTIONS_ARCHITECTURE.md`](docs/SUBSCRIPTIONS_ARCHITECTURE.md) | معمارية الخطط والاشتراكات والاستهلاك |
| [`docs/POSTHOG_ANALYTICS.md`](docs/POSTHOG_ANALYTICS.md) | تحليلات المنتج PostHog (اختيارية ومعطّلة افتراضياً): الإعداد والأحداث والخصوصية |
| [`docs/audit/STATUS.md`](docs/audit/STATUS.md) | الحالة الحيّة للتدقيق وبوابات التحقق |
| [`docs/audit/post-and-product-publishing-audit-2026-12-04.md`](docs/audit/post-and-product-publishing-audit-2026-12-04.md) | تدقيق مساري نشر المنشورات والمنتجات (P1–P20) وسِجل ما نُفِّذ |
| [`docs/archive/`](docs/archive/README.md) | تقارير تاريخية مؤرشفة — للمرجعية فقط وليست حالة حالية |

## ملاحظات صريحة

- **الدفع غير موصول بعد:** خطط Starter/Growth معروضة بلا مزوّد دفع؛ التفعيل اليدوي متاح عبر نقطة API الخلفية للوحة المالك (`POST /api/owner/workspaces/:id/subscription` — واجهة `/owner` نفسها للعرض فقط حالياً)، بينما `POST /api/subscription/plan` يرفض بدء فترة مدفوعة جديدة بـ`402 PLAN_PAID_REQUIRES_PAYMENT` ما لم يضبط المشغّل `MENA_ENABLE_SELF_SERVICE_PAID_PLANS` لتسوية خارج التطبيق. لا تُقدَّم كخطط قابلة للشراء قبل ربط الدفع وwebhooks التجديد والإلغاء.
- **حذف مساحة العمل:** يسجّل `POST /api/workspaces/current/deletion-request` طلب حذف قابل للتدقيق، وبعد انقضاء مهلة السماح (30 يوماً) ينفّذ العامل `workspace-deletion` التدمير تلقائياً (فك ويبهوك Meta، حذف مثيلات Evolution، مسح وسائط التخزين، وحذف صفوف المساحة وحسابات Clerk غير المنتمية لمساحة أخرى)؛ يُوصى بالتصدير المسبق قبل انقضاء المهلة.
- `.agents/` تعليمات عمل لوكلاء التطوير وليست كود تشغيل.
