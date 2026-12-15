# دليل الاختبار — MenaFlow

كيف تُشغَّل الاختبارات، وكيف تضيف واحداً جديداً دون أن تكسر بوابةً موجودة، وما
هي البوابات التي تمنع الانحدار. قواعد كتابة الكود نفسها في [`AGENTS.md`](../AGENTS.md)،
وهذه الصفحة عن الاختبار فقط.

## 1. التشغيل

```sh
pnpm test                                    # كل الاختبارات بلا قاعدة بيانات
pnpm verify                                  # lint + typecheck + test (البوابة المحلية قبل الدفع)
MENAFLOW_REQUIRE_PG=true pnpm test           # يفرض وجود PG بدل التخطي الصامت
pnpm test:pg                                 # نفس الشيء مع MENAFLOW_REQUIRE_PG=true
```

ملف واحد فقط (أسرع طريقة للتكرار):

```sh
node --experimental-strip-types --experimental-test-module-mocks --test \
  artifacts/api-server/src/routes/worker-tick.test.mjs
```

العلمان `--experimental-strip-types` و`--experimental-test-module-mocks` مطلوبان:
الأول لقراءة `.ts` مباشرة، والثاني لاختبارات التي تستبدل الوحدات بـ`mock.module`.
أمر `pnpm test` يضبطهما تلقائياً؛ عند استدعاء `node` يدوياً يجب إضافتهما.

اختبارات `*.postgres.test.mjs` تتطلب قاعدة حقيقية عبر
`artifacts/api-server/src/lib/test-support/pg-test-harness.mjs`، وتتخطى نفسها **بوضوح** إن لم يُضبط
`MENAFLOW_TEST_DATABASE_URL` (أو `MENAFLOW_TEST_PG_SOCKET`). في CI يُفرض
`MENAFLOW_REQUIRE_PG=true` ويفحص `scripts/verify-pg-tap.mjs` أن لا ملف PG يتخطى.

## 2. ثلاثة أنماط للاختبار — اختر أقلّها امتيازاً

كل نمط موجود ومستخدم في الشجرة؛ لا نضيف نمطاً رابعاً.

1. **استيراد مباشر لوحدة نظيفة** — للأرقام والسياسات النقية (بلا قاعدة ولا HTTP):
   `plan-change.test.mjs`، `quota-alert-policy`، `worker-tick-policy.test.mjs`.
2. **`mock.module` لوحدات المسارات** — حين يسحب ملف المسار كامل رسم الخادم بينما
   الاختبار يحتاج متعاونين اثنين فقط: `routes/worker-tick.test.mjs`،
   `routes/plans.test.mjs`.
   لاحظ أن مفتاح الاستبدال يُطابَق باسم الملف الأخير (`logger.ts` ≠ `logger`)،
   لذا إضافة استيراد جديد بامتداد مختلف قد يُفشل الاختبار — انظر رسالة الخطأ
   لا الكود.
3. **حزمة esbuild مع وحدة بديلة** — حين يجب تقديم المسار عبر Express حقيقي أمام
   Drizzle زائف: `routes/whatsapp-messages.test.mjs`، `routes/meta-webhook.test.mjs`،
   `routes/health.test.mjs`، ومؤخراً `routes/push-notifications.test.mjs`،
   `routes/account-details.test.mjs`، `routes/meta-inbox.test.mjs`،
   `routes/whatsapp-auto-replies.test.mjs`، `routes/meta-auto-replies.test.mjs`،
   `routes/whatsapp-direct-inbox.test.mjs`، `routes/whatsapp-sync.test.mjs`.
   النمط: بناء المسار الحقيقي بـesbuild، واستبدال المعتمديات بـ`onResolve`/`onLoad`،
   ثم تقديمه عبر `express()` على منفذ محلي.
   ثلاثة أمور توفّر إعادة الكتابة: (أ) برنامج `onResolve` يطابق أيضاً باسم الملف
   الأخير، فمفتاح الاستبدال `foo.ts` لا يطابق استيراد `../lib/foo`؛ (ب) حين يستدعي
   المسار `fetch` نفسه (مثلاً Graph)، استبدل ما يخصّ `graph.facebook.com` فقط ووجّه
   بقية العناوين إلى `realFetch`، وإلا فطلب الاختبار إلى خادمه المحلي يعلّق؛
   (ج) يجب أن يضبط المُختبر `req.log` لأن المسارات تسجل عبر pino-http.

القاعدة: إن كانت الوحدة تحت الاختبار نظيفة، فالاختبار مباشر. وإن كانت تفتح
قاعدة أو تقرأ شهادات، فاستبدل المعتمدية ولا تُشغّل البنية التحتية.

## 3. البوابات الرّatchet — لا ترفع الرقم أبداً

الفكرة في الشجرة أن الانحدار ممنوع بعددّاد لا ينزل، لا بجريمة واحدة كبيرة:

| البوابة | الملف | الاتجاه |
| --- | --- | --- |
| تغطية العقد (عمليات مُوثّقة) | `scripts/contract-coverage.test.mjs` | `MINIMUM_COVERED` يصعد، `MAX_UNDOCUMENTED` ينزل (اليوم 0) |
| طول الملف (`max-lines`) | `eslint.config.mjs` | العدّاد يصعد فقط |
| انحراف Prettier | `scripts/prettier-ratchet.test.mjs` | `MAX_UNFORMATTED` ينزل فقط (اليوم 292)، و`.mjs` ممسوك عند الصفر |
| تطابق الهجرات مع اللقطة | `scripts/verify-migrations.mjs` | وجود + عدم الإبطال + النوع + القيم الافتراضية + المفاتيح الأجنبية + الفهارس + تغطية `CHECK` + RLS |

عند تغيير رقم: انزله. رفعه يحوّل البوابة إلى زينة، والاختبار يذكر بالسبب.

## 4. إضافة مسار جديد

1. أضف العملية إلى `lib/api-spec/openapi.yaml` (العقد مصدر، والمعمل يولّد
   `lib/api-zod` و`lib/api-client-react` منه — لا تُعدَّل المخرجات يدوياً).
2. سجّل صراحةً بـ`router.get("/path", ...)` وليس `router.route(...)`، فحارس
   `route-guards.test.mjs` يقرأ التسجيل الحرفي.
3. كل مسار لا يمر بـ`requireWorkspace` يحتاج إدخالاً في `EXEMPT` في
   `routes/route-guards.test.mjs` يذكر الحماية البديلة، وإلا فالحارس يفشل مغلقاً.
4. إن كان المسار يقرأ سجلات مستأجر، يجب أن يكون لكل استعلام `workspaceId`.

## 5. ما الذي يُختبر اليوم وما الذي لا

- **مُختبر:** سياسات الخطط والاستحقاق والحصص، مسارات النشر والرسائل وصناديق
  الوارد وإعدادات المزامنة والردود الآلية، الهجرات، العقد، حراسات البيئة
  والنشر، واجهة المالك ولوحة المالك.
- **لا يُختبر:** الترتيب الزمني الحقيقي للعمال (تُختبر سياساتهم لا مؤقّتاتهم)،
  واتّصالات المزوّدات الخارجية (Evolution/Meta/OpenAI) — تُختبر منطق الرفض
  والمحاذاة حولها، لا الشبكة.
- **معروف ومُدار:** إشعار `posts_changed` داخل العملية فقط في `lib/post-events.ts`؛
  النسخ الأخرى تُغطّى بمستطلع `lib/post-change-poller.ts` كل 5 ثوانٍ طالما توجد
  قنّاة SSE مفتوحة.

بوابات الانحراف الثلاثة (Drizzle، Orval، بيئة التشغيل) تعمل في CI وتفشل عند
أي فرق، فتحقق منها محلياً بتشغيل خطوات `ci.yml` بالترتيب قبل الدفع.
