# تدقيق مسار تجميع رسائل واتساب قبل استخراج المنتجات

**التاريخ:** 2026-11-30 · **الفرع:** `arena/7684a8ca-menaflow-social-management-app` · **الحالة:** قراءة فقط — لم يُعدَّل الكود أو قاعدة البيانات.
**طريقة التدقيق:** تتبّع الاستدعاءات الفعلي من الويبهوك حتى نداء النموذج، وقراءة الـ schema والسياسات ودوال القرار. لم تُشغَّل أي عملية كتابة أو إعادة معالجة، ولم يُتصل بأي قاعدة بيانات. حيث يعتمد الاستنتاج على شكل الحمولة الحقيقي من Evolution (وليس على الكود) موسوم بوضوح «بحسب الاختبارات/المخطط».

---

## 1. الخلاصة التنفيذية

1. **وحدة التجميع الفعلية اليوم هي «الحزمة» (bundle) التي تُحلّ وقت معالجة الوظيفة**، لا وقت وصول الويبهوك: مكوّن رسائل متصلة عبر قرارات قبول صريحة في `mena_whatsapp_content_associations` (مكوّنات الاتصال accepted-edges، ≤50 رسالة)، **أو** أشباه الألبوم المؤكَّد من نفس `mediaGroupId` (مصدر `protocol_association` أو `provider_album_container`)، وإلا فالرسالة وحدها. لا وجود لتجميع بالنافذة الزمنية في المسار الحي — 5 ثوانٍ / 30 ثانية / 10 دقائق موجودة فقط كاقتراحات «بانتظار مراجعة» ولا تُربط رسائل تلقائيًا.
2. **الرابط الوحيد الذي يعمل تلقائيًا بين رسالة نصية وصورها هو الألبوم نفسه (هوية المزود)**. كل ربط آخر — ردّ على رسالة، مرحلتان من مرسل واحد، نص مجاور لصورة — يتطلب قرارًا بشريًا في شاشة المراجعة، أو «قرار اتحاد» (reply) عبر auto-accept.
3. **قناة الـ reply مُعطّلة فعليًا:** `replyToRemoteId` تُقرأ فقط من `payload.replyTo` أو `payload.contextInfo.stanzaId` في المستوى الأعلى (`whatsapp-sync.ts:470,586-591`)، ولا يوجد أي قراءة متداخلة (`walkRecords`) كما يحدث للألبوم. حمولات Evolution/Baileys تضع سياق الرد داخل `message.extendedTextMessage.contextInfo.stanzaId` (بحسب اختبارات المستودع نفسها)، فلا تُخزَّن أي قيمة — وبالتالي لا تتولد اقتراحات `WHATSAPP_BUNDLE_REASON.reply` ولا تشغيل auto-accept ولا حجب `waiting_association` المبني عليها.
4. **النتيجة العملية:** منتج واحد يُرسَل كنص مستقل ثم صور مستقلة (أو العكس) يُستخرج كبطاقتين منفصلتين/أكثر، ولا يلتئم إلا بعد ضغط التاجر «ربط» في الواجهة ثم إعادة الاستخراج. هذه أكبر فجوة تجميع مؤكدة.
5. **عند اكتمال الألبوم يُجمَّع النص+الصور معًا بشكل صحيح** (text-parent يتبناه الألبوم، أو association-parent)، ويُدرَس في نداء نموذج واحد مع حتى 3 صور (`MAX_VISION_IMAGES=3`) — بشرط أن تتضمن الصور حقول `messageContextInfo.messageAssociation` أو `albumMessage`.
6. **التجميع يحدث قبل نداء الذكاء الاصطناعي** (الحلّ عند بدء الوظيفة) ويُعاد تطبيقه بعده (سلسلة إصدارات + `analyzed_message_ids`) — وليس بعده فقط ولا بالنافذة الزمنية.
7. توجد **تسريبات/اصطدامات مؤكدة على مستوى قاعدة البيانات** (poison-pill في الويبهوك عند اختلاف مسار `groupId`/`groupJid`، ومهمة عالقة `waiting_media` بلا مخرج عند تعذر الوصول للعدد المتوقع)، ووثائق تشغيلية تصف سلوكًا غير موجود في الكود (ربط النص بالصور خلال 30 ثانية).

---

## 2. مخطط المسار الحالي

```text
Evolution MESSAGES_UPSERT (أو MESSAGES_SET/UPDATE/DELETE)
   │  header x-evolution-api-key
   ▼
POST /api/social/whatsapp/webhook            routes/whatsapp-sync.ts:759
   │  verifyWhatsAppWebhookSecret → 401 عند الخطأ
   ▼
enqueueWhatsAppWebhookDelivery               lib/whatsapp-webhook-inbox.ts:14
   │  deliveryKey = sha256(serialized body) — dedupe بالكامل للحمولة، payload مشفّر،
   │  onConflictDoNothing → 200 {duplicate} عند التكرار
   ▼  (جدول mena_whatsapp_webhook_inbox؛ المحتوى يُمحى بعد المعالجة)
[عامل whatsapp-webhook-inbox كل 2 ث، حتى 20 تسليم/دورة، SKIP LOCKED، backoff حتى 900 ث]
   ▼
processAcceptedWhatsAppWebhookEvent          lib/whatsapp-sync.ts:2050
   │  تطبيع اسم الحدث، فكّ الدفعات (batch) إلى أحداث منفردة
   │  المطابقة عبر instanceName → mena_whatsapp_connections (واحد فقط + status فعّال)
   ├──► رسالة خاصة (DM): upsert في mena_whatsapp_direct_messages (مشفّرة) + media DM
   │     (خارج نطاق استخراج المنتجات) — لا تدخل أي تجميع منتجات
   └──► رسالة مجموعة مختارة (mena_whatsapp_group_selections.selected=true):
        ▼
        persistImportedMessage                lib/whatsapp-sync.ts:342
        │  حارس المجموعة: JID مطابق للمجموعة المختارة (أو remoteJidAlt)
        │  id الرسالة = حقن upsert على (owner,instance,groupId,remoteMessageId)
        │  senderId = resolveMessageSenderId (participant/sender/businessPhone)   whatsapp-message-sender.ts
        │  النص = extractWhatsAppTextFromMessage (conversation/text/extendedText/caption…)
        │  mediaItems = extractMediaItemsFromMessage (image/video/doc/albumMessage…) whatsapp-message-scope.ts
        │  replyToRemoteId = payload.replyTo ?? payload.contextInfo?.stanzaId ?? null   ← لا يُقرأ contextInfo المتداخل
        │  mediaGroupId = resolveWhatsAppAlbumSource(…)                                 whatsapp-albums.ts:72
        │     ← album:sha256(owner|instance|groupJid|parentMessageId)
        │  sourceMediaPayload (jsonb) + row في mena_whatsapp_messages
        │  الربط/التبنّي: الأب بدون mediaGroupId يتبنى مجموعة الأبناء المخزّنة مسبقًا (relatedMessageIds)
        │  upsert DO UPDATE … setWhere workspace_id = ?                                 whatsapp-sync.ts:683-740
        ▼
        إنشاء وظائف استخراج (لكل رسالة محفوظة + الأب المرتبط)
        createHash("sha256", "whatsapp-product:"+workspaceId+":"+messageId)         whatsapp-sync.ts:786-803
        → mena_whatsapp_product_extraction_jobs (pending، بلا dedupeKey/idempotencyKey)
   ▼  (worker دورة 3 ث — «product-extraction»)
processWhatsAppProductExtractionQueue        whatsapp-product-extraction.ts:2277  (claims 3 وظائف، pending/…، SKIP LOCKED)
   ▼
processProductExtractionJob                  whatsapp-product-extraction.ts:1174
   │  ① قراءة الرسالة + إعادة حلّ العضوية FRESH:
   │     whatsappProductBundleMemberIds                                       whatsapp-product-extraction.ts:336
   │       = مكوّن القبول الصريح ∪ أشباه الألبوم المؤكد (canAttachWhatsAppAlbumMember)
   │     تعارض حزم/ألبومات → waiting_association (WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT)
   │  ② فحص «ارتباط غير محسوم» hasUnresolvedAssociation (نافذة ±10 دقائق)      whatsapp-product-extraction.ts:669
   │       يحجب فقط على اقتراحات من نوع reply (AUTO_ACCEPTABLE_BUNDLE_REASONS) — ومعطلة بسبب (§4.B)
   │  ③ بوابة الألبوم: expectedAlbumMedia من الأعضاء المؤكدين — إن كان أكبر من الصفوف
   │     → waiting_media 60 ث (تُعاد المحاولة؛ تُلغى إذا فشلت أي رسالة وسائط)    whatsapp-product-extraction.ts:1347-1373
   │  ④ decideWhatsAppMediaGate على كل رسائل الحزمة                            product-extraction-media-policy.ts
   │       inFlight → waiting_media 60 ث · لا شيء مقروء → failed · وإلا ready
   │  ⑤ المطالبة الجماعية claimWhatsAppProductGroupExtraction                  whatsapp-product-group-claim.ts
   │       قفل رسائل الحزمة بترتيب id + انتخاب مستدعٍ واحد للنموذج
   │  ⑥ المصادر = [{ id→محلي، groupId، messageTimestamp، replyToMessageId(داخل الحزمة فقط)، text≤6000 }]
   │     + حتى 3 صور stored (≤1024px) مع imageSourceIds                         whatsapp-product-extraction.ts:1470-1500
   ▼
extractWhatsAppProductCandidates            product-extraction.ts:671
   │  طلب واحد: (instruction + JSON مصادر + صور) — النموذج يرى المعرفات المحلية فقط،
   │  بلا أسماء مجموعات/هواتف/workspace/كتالوج
   ▼
تطبيع + تطابق (matchProductCandidate) + توصية مسودة
   ▼
PERSIST: مستندات productExtractionSuggestions (groupKey=نوع:bundle/album/message، version متسلسلة،
         analyzed_message_ids) + productExtractionSources + mena_product_match_candidates
   ثم: تحديث الوظيفة complete/SKIPPED_ALREADY_COVERED؛ الإصدارات تُسلسل حسب groupKey
```

موازٍ لذلك، **عامل «product-extraction-queue» (كل 60 ث)**: `autoQueueWhatsAppProductExtractions` (whatsapp-product-extraction.ts:2121) → لكل workspace به مجموعات مختارة:
1. **autoAcceptWhatsAppAssociationsForWorkspace** (whatsapp-association-auto-accept.ts:68): لكل مجموعة مختارة، آخر 60 رسالة، يقترح الأزواج ثم يقبل تلقائيًا فقط ما هو reason=reply (المعطّل عمليًا)، ويقرر `decideWhatsAppContentAssociation(accepted)` → يعيد فتح وظائف المجموعة (`reopenWhatsAppProductExtractionGroup`).
2. queueUnprocessedWhatsAppProductMessages(intent="automatic") — خلفية للمخلفات (يستثني من لديها أي وظيفة).

الوسائط: worker «media-download» (كل 3 ث) يختار رسائل `media_download_status='pending'` بـ `sourceMediaPayload` غير فارغ → ينزّل عبر Evolution → يخزّن (Supabase Storage أو محلي) → صفوف `mena_whatsapp_message_media` (mediaIndex/mediaType) + sha256 + إعادة استخدام الملفات المطابقة. الفشل النهائي `failed` (أو إعادة المحاولة المجدولة).

---

## 3. ما الذي تصل إليه Extraction Batch فعليًا؟

عند معالجة وظيفة ما، تُقرأ **العضوية الحالية** (وليست وقت الويبهوك)، ويُرسل للنموذج ما يلي فقط:

- `sources[]`: `{ id: "1..N"، groupId: "1" (رقم مجموعة محلي؛ الحزمة دائمًا مجموعة واحدة داخل الطلب)، time: ISO|null، replyToMessageId: رقم محلي|null (يُحلَّل فقط إذا كان الهدف داخل الحزمة)، text: ≤6000 حرف (`textBody ?? caption`) }`.
- `images[]`: حتى 3 صور «stored» من رسائل الحزمة (بترتيب `mediaIndex` ثم id؛ الحد الثابت في `product-vision-extraction.ts:34`)، بعد إعادة ترميزها وتقليصها، مع `imageSourceIds` محلية متوازية. رؤية الذكاء الاصطناعي خيار تشغيلي (`PRODUCT_VISION_EXTRACTION_ENABLED`).
- `workspaceCountry`: يُقرأ كسياق **للتسوية اللاحقة** للعملة الغامضة على الخادم فقط — **لا يدخل نافذة النموذج**.
- **لا تصل** للنموذج: أسماء المجموعات/الهواتف/JID، الهوية التاجر/العميل (فقط `senderRole` merchant/customer/unknown يُحسب لاحقًا)، الكتالوج، أسماء الأماكن، بيان المجموعة — المعرفات محليّة `"1..N"`.

الناتج: لكل مرشح منتج: `sourceMessageIds` (محلية → تُعاد للمعرّفات الأصلية عبر `remapProductExtractionCandidates`)، أدلة حرفية، ثقة محسوبة **في الخادم**، `groupKey` = `bundle:<hash> | album:<hash> | message:<hash>` (`whatsapp-content-association-logic.ts:whatsappProductExtractionGroupKey`)، نسخة متسلسلة لكل مجموعة (`version`, `itemIndex`)، `analyzed_message_ids` = كل رسائل الحزمة وقت القراءة، و`productExtractionSources` تربط الاقتراح بالرسائل (unique على workspace+message+suggestion+itemIndex).

الوظائف نفسها: وظيفة واحدة لكل رسالة (id = sha256 ثابت)، مكتملة/انتظار/فشل، بحالة تقدّم `stage` ومطالبة `claimToken` + `requestGeneration` (كل كتابة مشروطة بالتوكن) — see `product-extraction-lifecycle.ts` + `whatsapp-product-job-claim.ts`.

**التجميع يحدث قبل نداء الذكاء الاصطناعي** (حلّ الحزمة + الصور قبل الطلب)، ويُعاد تطبيقه بعده عبر تغطية الإصدارات (SKIPPED_ALREADY_COVERED) و` reopenWhatsAppProductExtractionGroup` عند اكتمال العضوية أو عند قبول قرار ربط لاحق — أي أنه نظام «تجميع مسبق + تصحيح إصدارات»، وليس «تجميع لاحقًا».

---

## 4. القواعد الحالية التي تحدد أن الرسائل تخص نفس المنتج

| # | القاعدة | المصدر (ملف:سطر) | تلقائية؟ | نوع الدليل |
|---|---|---|---|---|
| R1 | ألبوم المزود المؤكد: `mediaGroupId = album:sha256(owner,instance,groupJid,parentMessageId)` + `mediaGroupSource ∈ {protocol_association, provider_album_container}` | `whatsapp-albums.ts:72-105`، `whatsapp-message-scope.ts:97-138`، `whatsapp-sync.ts:488-560` | نعم | قوي (هوية مزود) |
| R1a | نص الرسالة نفسها يُبنى عليه كـ«أب ألبوم» (parent) يتبنى مجموعة الأبناء المُخزَّنة مسبقًا (relatedMessageIds) | `whatsapp-sync.ts:636-652` | نعم | قوي |
| R2 | مكوّن الاتصال عبر قرارات قبول صريحة في `mena_whatsapp_content_associations` (connected components على accepted edges؛ unique pair workspace+instance+group+pair) | `whatsapp-content-associations.ts` (getWhatsAppContentBundle)، `whatsapp-content-association-logic.ts` | القرار بشري/آلي، التوسع تلقائي | قوي (قرار) |
| R3 | توسعة أشباه الألبوم المضمّنة بالحزمة دون حواف صريحة، بشرط ألا توجد أزواج مرفوضة تربط عضوًا بالحزمة (`canAttachWhatsAppAlbumMember`)؛ تعدد الأحزمة على ألبوم واحد = تعارض → انتظار | `whatsapp-content-association-logic.ts:expandWhatsAppAlbumBundles` | نعم | مشروط |
| R4 | نفس مجموعة المحادثة + **نفس المرسل** + نافذة زمنية (اقتراح مراجعة: 10 ث `WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS`؛ اقتراحات تشغيل الحزمة: 10 دقائق `WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS`) | `whatsapp-association-suggestions.ts` | لا — مراجعة فقط | ضعيف |
| R5 | مراجع الـ reply (`replyToRemoteId == remoteMessageId لهدف داخل حزمة/run`) → reason=`WHATSAPP_BUNDLE_REASON.reply`؛ **هو الوحيد القابل للقبول التلقائي** ضمن AUTO_ACCEPTABLE_BUNDLE_REASONS | `whatsapp-association-suggestions.ts:197-203, 236-258` | نعم عبر auto-accept — لكن معطلة بـ(§4.B) | متوسط/قوي |
| R6 | «continuation» (بدء سطر بسعر/المتوفر/لون… أو رقم أولى مجرد من كلمات مميزة)، تطابق رموز المنتج المميز (تجريد السعر/اللون/العملة/الفئات العامة) مع انكور ضمن 10 دقائق، و`WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR` | `whatsapp-association-suggestions.ts:findWhatsAppProductBundleSuggestions` | لا — مراجعة/انتظار فقط | ضعيف |
| R7 | `message ID` / `remoteMessageId` كهوية رسالة فقط، وليس كدليل تجميع؛ reply يحله بالبحث `byRemoteId` ضمن الحزمة/المجموعة؛ المعرفات المحلية للنموذج «1..N» | `whatsapp-sync.ts`، `product-extraction.ts:toLocalProductExtractionSources` | — | مرجعي |
| R8 | `senderId` شرط لازم لكل اقتراحات الربط النص↔وسائط (لا اقتراح دون senderId؛ حزمة active تتطلب `lastSenderId === message.senderId`) | `whatsapp-association-suggestions.ts` | — | شرط حراسة |
| R9 | النطاق `workspaceId + instanceName + groupId + groupJid` شرط لازم لأي ربط أو تبنّي — لا ربط عبر محادثات/مجموعات/مساحات | `areWhatsAppMessagesInSameContentScope`، `sharesSuggestionScope`، `sameBundleScope` | — | شرط حراسة |
| R10 | `timestamp` — تُستخدم الترتيبات والنوافذ (§R4/R6) واشتقاق `messageTimestamp` (payload.timestamp → messageTimestamp → t → message.*) — **لا تُستخدم لإغلاق حزمة** (لا «حزم جاهزة بعد 5 ثوانٍ» في المسار الحي) | `whatsapp-sync.ts:519-527`؛ نوافذ: `WHATSAPP_ASSOCIATION_SUGGESTION_WINDOW_MS`، `WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS` | — | ثانوي |
| R11 | `reply_to` في المصادر (`replyToMessageId`) يُحلّ للنموذج **فقط داخل أعضاء الحزمة** — رسالة مقتبسة خارج الحزمة تصل كـnull | `whatsapp-product-extraction.ts:1476-1481` | — | تفصيلي |
| R12 | `deduplication`: (أ) الويبهوك: deliveryKey=sha256(الحمولة كاملة) مع 7 أيام احتفاظ؛ (ب) الرسائل: unique (owner,instance,groupId,remoteMessageId) و unique ثانٍ على groupJid؛ (ج) jobs: id ثابت sha256 → onConflictDoNothing؛ (د) media: unique بفهرس mediaIndex+mediaType + إعادة استخدام sha256؛ (هـ) الاقتراحات: unique version key؛ analyzed_message_ids للتغطية | `whatsapp-webhook-inbox*.ts`، schema/social.ts، `whatsapp-product-extraction.ts`، `whatsapp-media-download.ts` | — | منع ازدواج |
| R13 | `source_key` = sha256(sorted(معرّفات الرسائل)) يُخزَّن على الاقتراح؛ ليست فريدة بالقاعدة — مفتاح تتبّع فقط؛ `extractionInputHash` = `job.idempotencyKey` (يُضبط فقط في المسار اليدوي/re-queue، null لوظائف الويبهوك) | `product-extraction.ts:533-540`، `whatsapp-product-extraction.ts:1864` | — | تتبّع |
| R14 | `chat/group`: المجموعة المختارة شرط للمعالجة؛ مجموعة المجتمعات/الإعلانات تُوحَّد عبر `MenaWhatsAppGroupJids` وparentGroupId (اختيار الأب يغطّي الأبناء) | `whatsapp-sync.ts:2432-2470`، `whatsapp-message-scope.ts` | — | شرط حراسة |

**خلاصة القواعد:** تجميع فعلي = R1 ∪ R2 (+ توسيعة R3). كل ما عداها R4/R6 **اقتراحات مراجعة فقط**؛ R5 القابلة للأتمتة معطّلة فعليًا (§4.B). لا توجد قاعدة «صمت N ثوانٍ» أو «آخر مرسلين بين منتجين» في المسار الحي — الوثيقة `HOW_IT_WORKS.md:188` تصف مسارًا منفذًا جزئيًا وليس حيًّا.

### §4.B كسر قناة reply (تأكيد بالكود)

- موضع القراءة الوحيد لـ reply: `whatsapp-sync.ts:470` (`asRecord(payload.contextInfo)`) و`:586-591` (`payload.replyTo` / `payload.contextInfo.stanzaId`) — **لا تداخل ولا walkRecords**.
- في المسار، `payload` المُمرَّر لـ persistMerged = `{...eventPayload, ...candidateRecord, message: candidateRecord, …}` — سياق الرد من Evolution يقع تحت `message.extendedTextMessage.contextInfo.stanzaId` (أو `imageMessage.contextInfo`) — مستوى داخل مستوى. لا يوجد أي حقل `contextInfo`/`replyTo` في المستوى الأعلى في أي شكل مُثبت بالاختبارات للمستودع.
- النتيجة: `replyToRemoteId` يُخزَّن NULL دائمًا لأغلب الحمولات الحقيقية → `findWhatsAppProductBundleSuggestions` لا ينتج `WHATSAPP_BUNDLE_REASON.reply` → `selectAutoAcceptableProductBundleSuggestions` (الذي لا يقبل إلا reply) فارغ → لا `hasUnresolvedAssociation` حاجب ولا `autoAcceptWhatsAppAssociationsForWorkspace` يقبل شيئًا (ما لم تكتب الواجهة قرار «قبول» يدويًا عبر `POST /social/whatsapp/content-associations`).
- ملاحظة: حجب النموذج «waiting_association» نفسه يصبح عمليًا نادر الوصول/غير ممكن إلا عبر (أ) تعارضات الألبوم/تفاوت التواريخ (`WHATSAPP_ALBUM_HISTORY_CONFLICT` / `WHATSAPP_BUNDLE_HISTORY_CONFLICT`)، أو (ب) حزم متضاربة (`ASSOCIATION_BUNDLE_TOO_LARGE`/multiple bundles على ألبوم واحد) — أي ليس مرجع الرد.

---

## 5. سيناريوهات ومصيرها الفعلي في الكود

| السيناريو | المصير الفعلي |
|---|---|
| **نص + صورة في رسالة واحدة (caption)** | رسالة واحدة، `caption` تُقرأ كـ`text`، وسائط تُنزَّل، وظيفة واحدة → **وحدة واحدة صحيحة** (النص يُقرأ مع الصورة في نداء واحد). |
| **نص + عدة صور كألبوم مزوّد (`albumMessage` أو `messageContextInfo.messageAssociation`)** | رسالة/رسائل بنفس `mediaGroupId` المؤكد، مصدر `provider_album_container`/`protocol_association` → حزمة واحدة، وظيفة لكل رسالة لكن القراءة للجميع معًا، صور ≤3، نسخة اقتراح واحدة (المجموعة تُرقّى بإصدارات). ✓ (مع ملاحظة ≤3 صور) |
| **نص مستقل ثم (بعده مباشرة/بعد دقائق) صورة مستقلة لنفس العرض، لا ردّ، لا ألبوم** | **بطاقتان منفصلتان دائمًا**: وظيفة النص تقرأ النص فقط قبل وصول الصورة؛ وظيفة الصورة تقرأ الصورة فقط. الرابط الوحيد المعروض: بطاقة اقتراح R6 (`WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR`) في الواجهة — «بانتظار قبول التاجر». |
| **صورة ثم نص (وصول معكوس زمنيًا)** | نفس الانقسام أعلاه؛ النص الواصل لاحقًا لا يُضمّ تلقائيًا مع الصورة السابقة. |
| **عدة رسائل متتابعة لنفس المنتج (وصف ثم سعر ثم ملاحظات)** | كل رسالة وظيفة مستقلة؛ لا ضم إلا R2 (قرار) أو R1 (ألبوم) — التسلسل ذاته لا يُنشئ رابطًا (R6 فقط يقترح، بانتظار مراجعة). |
| **عدة صور بدون نص، ليست ألبومًا** | كل صورة وظيفة مستقلة → استخرج رؤى مستقلة؛ vision معطّل ⇒ كل واحدة تنتهي `PRODUCT_TEXT_REQUIRED`/NEEDS_TEXT. لا توجد رسالة «غلاف» تجمعها. |
| **منتجان متقاربان زمنيًا من نفس المرسل (لا ألبوم/رد)** | لا يُمزجان تلقائيًا (الجيد) — لكنهما أيضًا لا يرتبطان ببعضهما أبدًا؛ كل منتج يحتاج ألبومًا/قرار ربط بمكوناته. ولا خطر دمج إلا بقبول تاجر خاطئ (R4/R6) — راجع §7.M4. |
| **النص يصل قبل الصور أو العكس داخل ألبوم مزود** | النص يُقرأ أولًا منفردًا (الألبوم لم يكتمل) → بطاقة نص؛ ثم تصل الصور → وظائفها تُعيد القراءة بحزمة كاملة وتُنشئ إصدارًا أحدث (SKIPPED_ALREADY_COVERED/REEXTRACTED_GROUP_GROWN). **تصحّح ذاتيًا لكن بنسخة/إصدار وسيط مهدور**؛ العكس (صور أولًا ثم نص-أب): آلية «الأب يتبنى» تعيد قراءة المجموعة مع النص. |
| **الألبوم يصل عبر عدة ويبهوكات** | انتظار حتى `mediaGroupExpectedCount` صفوف وسائط عبر بوابة `expectedAlbumMedia` (أو فشل أي وسائط)؛ عند الاكتمال تُقرأ المجموعة — انظر §6.C5 للجمود عند تعذر الوصول للعدد. |
| **مجموعة فيها منتجان مختلفان صراحة (ردّ مرسل على رسالة منتج آخر)** | لا يُقبل تلقائيًا؛ reply مقترح «مراجعة» فقط — إن قبلها التاجر خطأً، يمتزج المنتجان (M4). |
| **صورة منتج «أ» + نص منتج «ب» لنفس المرسل خلال نفس العشر ثوانٍ** | اقتراح مراجعة واحد لكلٍّ باتجاه الآخر؛ لا قبول تلقائي (ليس reply مؤكدًا) ⇒ لا دمج دون تاجر. |
| **albumMessage بلا عناصر + أبناء association لاحقون** | الحاوية رسالة «provider_album_container» بعدد متوقف على expectedImageCount؛ يربطها بأبنائها عبر `whatsappAlbumId(parentMessageId)` — يعمل (هذا الشكل مختبر). |
| **association MEDIA_ALBUM بلا `parentMessageKey.id` صالح** | `messageType=albumMediaUnresolved`، `mediaGroupId=null` → **الصورة يتيمة إلى الأبد** (لا انضمام ممكن لأي حزمة) — صمت تام. |
| **نفس الرسالة مُعاد تسليمها بنفس الحمولة** | deliveryKey مكرر ⇒ duplicate؛ وإن تغيّر غلاف الحمولة (نفس الرسالة بمفتاح/حدث مختلف) ⇒ upsert بالمعرف يمتصها، والوظائف `onConflictDoNothing`. |
| **وسائط أُنزلت بعد الاستخراج (photo late)** | `relinkCompletedExtractionMedia` يلحقها بالمنتج/الاقتراح؛ لكن الاقتراح المقروء نصًا فقط لا يُعاد كتابته من تلقاء نفسه إلا بنموّ الحزمة/قرار. |
| **رسالة حُذفت** | mark deleted؛ jobs تتحول complete/SKIPPED_MESSAGE_UNRECEIVABLE؛ لا تُقرأ. |
| **رسالة في مجموعة غير مختارة** | لا تُخزَّن أصلًا في مسار الاستخراج (GROUP_NOT_SELECTED). |
| **DM نص/صورة** | مسار mena_whatsapp_direct_messages — **لا تدخل استخراج المنتجات إطلاقًا** (قرار معماري، لا تجميع). |

ترتيب المصادر داخل الملف: `orderBy(asc(messageTimestamp))` **بدون فاصل تعادل** لرسائل الألبوم (كلها بفارق نفس الثانية) — ترتيب غير حتمي بين تشغيلات مختلفة لنفس المجموعة (الأثر: معرفات مصدر محلية «1..N» متبدلة؛ التكافؤ بالمقترحات يبقى سليمًا لأن analyzed_message_ids مجموعة).

---

## 6. المشاكل المؤكدة (Confirmed)

> معيار التأكيد: سلوك ثابت في الكود يُظهر النتيجة عند توفر شرطها، أو تناقض موثّق بين مرجعية المستودع والكود الحي. التوفر في الإنتاج لدى مساحة معينة يحتاج بيانات (لا أُقرّ به).

**C1 — لا يوجد أي ربط تلقائي بين النص وصوره خارج الألبوم/الرد.** النص والصور المستقلة تُستخرج بطاقات منفصلة؛ لا يوجد «انتظار 30 ثانية ثم ضمّ» ولا غلق حزم بالصمت. (whatsapp-sync.ts:786؛ عدم وجود استدعاء لـ `whatsappTextAlbumAssociationMs` في أي مسار حي.)
**C2 — قناة الـ reply معطّلة:** `replyToRemoteId` لا يُعبَّأ من حمولات Evolution المتداخلة ⇒ auto-accept الإنتاجي فعليًا لا يقبل شيئًا؛ واقتراحات `WHATSAPP_REPLY_REFERENCE` لا تتولد. (§4.B؛ `whatsapp-sync.ts:470,586`؛ لا `walkRecords` لأغراض reply.)
**C3 — تناقض الوثائق مع التنفيذ:** `HOW_IT_WORKS.md:188` يذكر «WHATSAPP_ALBUM_SETTLE_MS 5 ثوانٍ حتى تكتمل الصور» و«نص مجاور لنفس المرسل قد يُربط بالألبوم خلال 30 ثانية»؛ كلاهما (وأيضًا `whatsappTextNeedsAssociationWait`، `whatsappStandaloneMediaNeedsAssociationWait`، `whatsappAlbumCompletionState`، `resolveWhatsAppContentGroupKey`، `groupWhatsAppAlbumItems`) **دوال ميتة** — غير مستدعاة من أي مسار حي. لا توجد مهلة استقرار تسبق القراءة.
**C4 — النص يُقرأ منفردًا قبل اكتمال الألبوم:** القراءة بلا تجميد؛ تشغيل استباقي يسبق وصول الصور عادةً (job pending في ثوانٍ) ⇒ نسخة وسيطة منقوصة ثم إصدار أحدث عند اكتمال العضوية. تصحيح ذاتي لكن بإهدار اعتمادات AI وطبقات إصدارات.
**C5 — قناة جمود `waiting_media`:** إذا كان لأعضاء الألبوم المؤكدين `mediaGroupExpectedCount > 0` ولم تكتمل صفوف الوسائط (مثلاً `syncImagesEnabled=false` للمجموعة، أو الصور غير متاحة عبر Evolution) وليس أي عضو بحالة `failed` ⇒ لا يصل عدد الصفوف أبدًا إلى المطلوب ⇒ الوظيفة تبقى `waiting_media` بلا حدود زمنية؛ المسح كل 5 دقائق (`releaseJobsWaitingOnTerminalMedia`) لا يحرّر إلا الوظائف التي رسالتها بحالة media failed أو خطؤها `WHATSAPP_MEDIA_DOWNLOAD_FAILED` — هذه الحالة غير مشمولة. النتيجة: انتظار أبدي غير مكلف لكن مرئي فقط كـ«معلق».
**C6 — poison-pill في صندوق الويبهوك:** إعادة تسليم حمولة لرسالة موجودة بمفتاح تبنّي مختلف (تغيّر `groupId` للمجموعة بعد توحيد الهوية بين JIDs — whatsapp-group-identity): onConflict target على (owner,instance,groupId,remoteMessageId) لا يتطابق ⇒ INSERT يصطدم بالفهرس الفريد الثاني (owner,instance,groupJid,remoteMessageId) ⇒ خطأ Postgres 23505 ⇒ persist يفشل ⇒ التسليم يُعاد للأبد (backoff حتى 900 ث، بلا حدّ محاولات؛ المسح بعد 7 أيام فقط، ويُسجَّل كـ«deliveries expired before processing»). ومثله: `setWhere` لا يتطابق ⇒ `saved` فارغ ⇒ `WHATSAPP_MESSAGE_SAVE_FAILED` — نفس العاقبة. (whatsapp-webhook-inbox.ts:36-61؛ whatsapp-sync.ts:683-~740؛ الفهارس: schema/social.ts mena_whatsapp_messages)
**C7 — وظيفة تُنشأ لكل رسالة مختارة بغض النظر عن productAutoExtract:** الويبهوك ينشئ job لكل رسالة مجموعة مختارة (حتى في الوضع «اليدوي» الافتراضي `DEFAULT false` بترحيل 20261128010000)، والعامل يعالج كل `pending` دون استشارة التبديل؛ التبديل يحكم فقط backfill المجدول و«إعادة فتح» الوظائف المستقرة عند قبول قرار. الوثائق تعد بـ«وإلا يبقى يدويًا — التاجر يضغط». تطابق النية/الوثيقة مع الكود غير محسوم — يحتاج قرار منتج (الأثر: قراءة AI لكل رسالة واصلة).
**C8 — علامة العميل تُلوّث `mediaGroupId` بلا دليل:** `extractWhatsAppMediaGroupId` يقبل أي حقل `mediaGroupId`/`albumId`/`groupedId`… من أي مصدر في الحمولة ويشتقّ منه معرف مجموعة (مصدر NULL → غير مؤكد). لا يُستعمل للتجميع في أي موضع (الكل يفلتر بالمصدر المؤكد) لكنه يُكتب على الصف ويشعل `mediaGroupIsAlbum=true` — بيانات مشوّشة صامتة في الأعمدة (`whatsapp-message-scope.ts:extractWhatsAppMediaGroupId`).
**C9 — `analyzed_message_ids` تغطية القبول لا تعني إغلاق الحزمة:** في multi-product ألبوم، عدة عناصر بنفس مصدر الرسائل ⇒ كل عنصر يُكتب مستقلًا — سليم — لكن إذا تغيّر `itemIndex` بين الإصدارات (منتج سُحب من النص) فإن آلية الـ supersede العامة لا تضمن زوال الطبقة أعلاه المكررة من راحة التاجر (اعتماد على `itemIndex` ثابت + مراجعة بشرية إلزامية = مقبول للتصميم الحالي).
**C10 — `missingAlbumParentKey` (association بلا parentMessageKey صالح) ⇒ الصورة يتيمة دائمًا وبلا أي إشارة خطأ ظاهرة** (`albumMediaUnresolved` فقط في messageType) — قد لا يظهر للتاجر.
**C11 — ترتيب المصادر بلا فاصل تعادل** (§5) ⇒ معرفات محلية غير مستقرة عبر أعيد المعالجة؛ مرغوب فاصل ثانٍ (mediaGroupIndex, id).
**C12 — نافذة المراجعة للاقتراحات 10 ثوانٍ/10 دقائق تعتمد `messageTimestamp ?? createdAt`، ونوافذ مختلفة الأحجام لنفس المفهوم** (10ث للاقتراح، 10د لاقتراحات تشغيل الحزمة، نافذة 60 رسالة حديثة لـauto-accept) — لا اتساق، وتوثيق داخلي غير متطابق.

## 7. المخاطر المحتملة (Risks)

**M1 — انقلاب اكتمال الألبوم عبر المزود:** حمولة واحدة فيها `albumMessage` بعناصر **و** رسائل association منفصلة لنفس الصور ⇒ صور مزدوجة التخزين (يحدّها dedup بالـ sha256) وفرص ازدواج بطاقات — يعالجها الإصدارات لا المنع.
**M2 — ألبوم منتجين مختلفين عمدًا (تاجر ينشر منتجين في ألبوم واحد):** تُفرض قراءة واحدة → عناصر متعددة داخل اقتراح واحد (detectGroupDisagreement يرفع mixedGroup للمراجعة) — سليم جزئيًا، لكن نموذج «البطاقة لكل منتج» ينكسر كهوية إصدار واحدة مشتركة (سلسلة إصدار واحدة تخدم منتجين).
**M3 — قرار ACCEPT خاطئ يدمج حزمتين:** accepted edge واحدة تكفي لدمج مكوّنين (مع توسعة الألبوم R3): لو قبل التاجر نص منتج «أ» مع صورة منتج «ب» (نفس المرسل، نفس العشر ثوانٍ) تمتزج بطاقتا المنتجين وتُستبدل الاقتراحات السابقة لكليهما تلقائيًا — قابل للاسترجاع يدويًا لكنه صامت.
**M4 — auto-accept عبر reply بعد إصلاح C2 دون حراسات إضافية:** مجرد قبول كل reply (reason=reply) قد يربط رد تاجر على رسالة عرض سابقة بما لا يخصها (رسالة ترويج سابقة)؛ النافذة/المرسل/النطاق موجودين لكن لا «فصل دلالي» — يجب إبقاء البشر في المسار للحالات الغامضة أو استبدال reply بدليلين.
**M5 — تجميد الويبهوك (lease 120 ث) وانقلاب العامل:** إذا تجاوزت المعالجة ال lease (network timeout طويل لغرض الرد الآلي مثلاً)، قد تلتقط دورة أخرى التسليم نفسه → تنفيذ مزدوج للمسار باستثناءات idempotent عامة (inbox: payload يمحى بعد النجاح لكن الفشل قبل المسح يعني retry مزدوج) — آليات منع التكرار موجودة لكن التعافي من crash أثناء نداء AI طويل غير مضمون؛ الحل مطبق جزئيًا (claimToken للـ jobs).
**M6 — إعادة تعيين مجموعة JID (community↔announcement):** حقن `groupId` جديد لنفس الـ JID ⇒ مطابق C6 (23505). وأيضًا `replyToRemoteId` قد يشير لرسالة لم تُستورد (history) ⇒ reply محلي يظهر null للنموذج.
**M7 — التزامن بين webhook refresh وmedia worker وassociation reopen على نفس مجموعة:** ثلاث حلقات تكتب نفس الصفوف؛ كلٌّ منها له guards، لكن لا transaction يغطي «حلّ العضوية → نداء النموذج → الكتابة» — فجوة زمنية بين ① و⑥ قد يدخل فيها عضو جديد بعد حلّ الحزمة؛ يعالجها re-check داخل القفل بعد claim (freshCoverage) — سليمة التصميم، لكنها قد تكرر نداء نموذج ناشئ (RECORDED مقابل SKIPPED_ALREADY_COVERED).
**M8 — الاستنزاف:** history import (حتى 10k رسالة) ينشئ jobs لكل رسالة ⇒ تكلفة AI وسلوك «أقدم أولًا» — لا يميّز بين مجموعة auto وأخرى manual فعليًا (C7). بوابة الحصة موجودة (pauseWorkspaceExtractionQueue) لكنها بعد النافذة الصغيرة.
**M9 — `expectedAlbumMedia` يُحسَب بـ`Math.max` عبر الأعضاء:** عضو واحد يعلن 100 صورة يجمّد المجموعة حتى يراه صاعدًا أو فاشلًا نهائيًا؛ سقف `Math.min(count, 100)` موجود لكنه سخي.
**M10 — `hasUnresolvedAssociation` نافذة ±10 دقائق:** اقتراح reply قديم (>10 د) خارج الاستثناء يُتجاهل كحجب؛ الواقع أن مراجع الرد مربوطة بمطابقة مباشرة بغض النظر عن العمر في الاستعلام ذاته (OR equality) — سليم؛ لكن سياقات لا تتضمن أعضاء حزم أخرى >10 د ⇒ لا حاجب هناك — سلوك مقبول، موثق للتفسير فقط.
**M11 — قرارات الربط تُخزَّن pair-only:** لا يوجد «مجموعة رفض» أو قائمة استثناءات مرسل؛ رفض زوج واحد يمنع استنتاج اتحاداته فقط — لا يتبعه تعطيل اقتراحات R4 المستقبلية (بحق، لكنها تبقي ضوضاء بطاقات مراجعة للمنتج).
**M12 — حجم جدول edges غير محدود:** كل قراءة صفحة رسائل وكل وظيفة تجلب كل edges المجموعة + BFS — O(E) لكل تفاعل؛ سينمو بلا حدّ نظري (لا أرشفة/حذف للقرارات).
**M13 — توحيد الهوية (group identity) مع JIDs البديلة:** عند الانتقال من هاتف-JID إلى LID إلخ، التطابق يتم على الـ JID و`remoteJidAlt` المخزّنين؛ أي شكل كتابي آخر يُسقط الرسالة بصمت (GROUP_JID_MISMATCH).
**M14 — حساسية `x-evolution-api-key` ثابتة على مستوى التطبيق (ليست متغيرة لكل instance):** تسرب المفتاح = انتحال تسليم أي workspace في هذا النشر — ليس تجميعًا، خارج التدقيق، يُذكر للإنذار فقط.

## 8. أين تنفصل رسائل المنتج الواحد (حدود الحزمة الحالية)

1. نص + صوره كرسائل مستقلة، بلا ألبوم/رد (الحالة الأكثر شيوعًا لتجار يوثقون يدويًا).
2. نص لاحق لألبوم/صور مستقلة (لا ضم بالزمن).
3. صور متتابعة دون نص لمنتج واحد، ليست ألبوم مزودًا.
4. وصف ثم سعر ثم ملاحظات — ثلاث بطاقات.
5. النص/الصور عبر فترتين >10 دقائق (لا نافذة تربطهما).
6. وسائط انتهت صلاحيتها لدى Evolution ⇒ تُقرأ النصوص مع «فقدت الصور» — لا البطاقة تكتمل.
7. ألبوم يطلب أكثر مما وصل (expectedCount) ⇒ الصور الموجودة ممنوعة من القراءة حتى الاكتمال (C5 حالة الجمود).
8. أحد أعضاء الحزمة حُذف (`messageStatus='deleted'`) ⇒ وظيفته تتحول complete/SKIPPED_MESSAGE_UNRECEIVABLE، لكن **النص والوسائط المخزّنة للعضو المحذوف تبقى في الحزمة** بالنسبة لبقية الأعضاء (حلّ الحزمة وقراءة المصادر لا يفلتران على `messageStatus`؛ الشرط موجود فقط على حامل الوظيفة) ⇒ يُقرأ محتواه مع العرض كأنه قائم — حذف رسالة لا يمنع استهلاك AI لما خزّنه النظام عنها سابقًا.
9. ردّ على رسالة من خارج الحزمة/المجموعة/التاريخ ⇒ لا مرجع محلي ⇒ يُفشل صمتًا إلى null.
10. عند وجود أكثر من حزمة على ألبوم واحد ⇒ تعارض، انتظار أبدي ما لم يقرر التاجر.

## 9. أين يمكن أن تختلط منتجات مختلفة

1. ألبوم مزوّد يحتوي منتجين (M2) — قراءة واحدة إلزامية، سلسلة إصدار واحدة.
2. قبول خاطئ من التاجر يربط نص منتج بصور منتج آخر (M3) — مع توسعة R3 يزحف الدمج لحزمة أكبر.
3. مجموعة تحمل منتجًا واحدًا لكن تاجرين/بائعَين ينشران فيه — حزمة تتضمن أكثر من بطاقة عبر `multi-item` — سلوك مقصود للمهمّة المشتركة لكنه لا يميز رسميًا «منتجات أكثر من تاجر».
4. بعد إصلاح C2، reply على رسالة عرض قديمة/ترويج قد تضم عرضًا قديمًا مع منتج جديد (M4) — يصير ممكنًا حينها؛ اليوم مستحيل عمليًا.
5. `canAttachWhatsAppAlbumMember` يمنع التكاثر عبر رفض **زوجي** فقط؛ منتجان رفض الربط بين بعض أعضائهما قد يختلطان عبر عضو ثالث مقبول من كليهما (transitive merge by design of connected components).
6. توحيد الهوية بين announcement/community ينقل رسائل عبر مجموعات موحدة الوالد — حدود الحزمة تظل groupId، لا parent — لن تختلط بين مجموعتين موحدتين ما دامت لكل مجموعتها groupId مختلف؛ التوسعة فقط عبر parentGroupId للاختيار لا للابتعاد.

---

## 10. أبسط تصميم موثوق مقترح للتجميع

**المبادئ الحاكمة (10 سطور):**
1. التجميع **قبل** أي نداء نموذج، وبقرار واحد حتمي قابل لإعادة الحساب من البيانات المخزنة فقط.
2. ثلاث درجات دليل لا تُخلط: **مزوّد > مرجع صريح > قرار تاجر**؛ وما دون ذلك بطل مراجعة، لا تجميع.
3. الحزمة تكتمل **بالمهمة الساكنة (quiescence)** لا بالزمن: «لا رسالة جديدة من نفس (group, sender) منذ سكوت N ثوانٍ» أو «الاكتمال المُعلن (expectedCount)» — أي قرار سبّاق يُستعاد بإصدار جديد.
4. **كاتب واحد** يغلق الحزمة ويصدر job واحدًا لها؛ الوظائف الفردية لا تنافس على نفس العضوية.
5. كل شي قابل لإعادة التشغيل بدون تكرار: dedupe بالمجموعة لا بالرسالة.
6. الفشل يعلن نفسه: أي حزمة معلقة بسبب وسائط/قرار تظهر للتاجر بسببًا واضحًا وزر.
7. لا تعرف المجموعة عن catalog أو AI — وحدة تجميع نقية لجولة واحدة.

**التغييرات المقترحة (أصغر ما يكفي):**

**أ) إصلاح C2 (الأعلى أثرًا، ~سطر واحد + اختبار):** عند بناء صف الرسالة، احسب `replyToRemoteId` بمسح متداخل (walkRecords كما في الألبوم) عن `contextInfo.stanzaId` داخل `extendedTextMessage|imageMessage|videoMessage|documentMessage` + `quotedMessage`. الاستفادة الفورية: R5 يعمل كما هو — auto-accept يقبل ردودًا مؤكدة فقط، و`waiting_association` يحجب البوح عن البطاقات نصف المكتملة.

**ب) تعريف الحزمة عند الإدراج — «جلسة سكوت»:** عيّن `bundleKey` اختياريًا على الرسائل:
`bundleKey = albumKey | ((groupId:sender:يوم) + rolling-silence)`؛ أي لو وصلت رسالة لنفس (groupId, senderId) وآخر رسالة لها > `BUNDLE_SILENCE_MS` (مثلاً 60–120 ث) بعد سابقاتها → كتلة جديدة؛ وإلا تنضم لنفس bundleKey. التنفيذ: لا حقل جديد مطلوب — bundleKey يُحسب اشتقاقيًا في وقت القراءة كما اليوم، لكن أضف شرطًا واحدًا: وظيفة الاستخراج تُجدول أول مرة عند `now + BUNDLE_SILENCE_MS` (بدلًا من now) وتُعاد جدولتها مع كل رسالة جديدة للنفس (groupId, senderId) — "debounce" حقيقي. النتيجة: النص+الصور المتتابعة ضمن مهلة السكوت تُقرأ **مرة واحدة** بلا تدخل تاجر؛ والألبوم المزود يُستثنى من الانتظار (يغلق بالاكتمال أو صمت، أيهما أولًا).

**ج) إغلاق الحزمة الجزئي على حدّه الأقصى:** `BUNDLE_MAX_WAIT_MS` (مثلاً 6–10 دقائق) — تُغلق بالقوة وتُقرأ بما فيها (لهذا المنتج القسم 3 داخل نفس العرض).

**د) رفع حجب وسائط الألبوم مع مخرج فشل حقيقي:** حين يفشل تنزيل عضو نهائيًا، انتقل المجموعة لقراءة «بما وصل» فورًا (موجود جزئيًا) + وسم `mediaState=lost` — ولا waiting_media غير منتهٍ أبدًا؛ وأضف sweep للوظائف waiting_media في C5 (أو احذف الشرط الذي يعطلها عبر syncImages).

**هـ) حسم قرار واحد لكل حزمة:** auto-accept حصرًا لدليلين مجتمعين: reply مؤكد + (نفس المرسل أو حضور ألبوم مشترك) — ولا توسع R3 إلا عبر قرار صريح، مع سجل «سبب القبول».

**و) ترتيب حتمي:** `orderBy(messageTimestamp, mediaGroupIndex NULLS LAST, id)` في كل قراءة مصادر.

**ز) dedupe على مستوى الحزمة:** اجعل jobs تتجاهل الرسائل المغطاة بالفعل في آخر إصدار مكتمل (موجود عبر analyzed_message_ids — اكتمه بعكس اتجاه النسخة).

**ح) فرز يدوي لا تمتزج فيه المنتجات:** إن اكتشفت القراءة أكثر من منتج بألبوم واحد، احفظ اقتراحًا لكل عنصر (موجود) لكن بـ`groupKey` لكل عنصر (itemIndex مضاف) كي تتبع سلاسل الإصدار منتجًا واحدًا.

**ط) dead-letter صريح للويب هوك:** 8 محاولات ثم تحويل التسليم إلى جدول «مرفوض» (لا إعادة للأبد) + تنبيه في Diagnostic — يغطي C6.

**ي) خطوة وحيدة بلا كود:** تحديث `HOW_IT_WORKS.md` ليطابق التنفيذ الفعلي (أو إغلاق الفجوة C3 حسب قرار المنتج) — الوثائق اليوم تقود التاجر/المهندس إلى سلوك غير موجود.

**لماذا هذا «أبسط» وموثوق:** لا جداول جديدة، لا خدمات جديدة — تغيير واحد في مصدر reply، شرط debounce على nextRunAt، وشرط اكتمال/سكوت في بوابة واحدة موجودة (mediaGate/group claim)، وضبط سياسي لـ AUTO_ACCEPT. كل قطعة قابلة للمسح وحدها (unit) وتعيد الحساب حتميًا من الصفوف.

---

## 11. أسئلة التدقيق الستة — بإجابات مباشرة

1. **ما هي وحدة التجميع الحالية فعليًا؟** حزمة = مكوّن قرارات قبول (connected component، ≤50) ∪ أشباه ألبوم مزوّد مؤكد، تُحل وقت معالجة الوظيفة؛ ما دون ذلك رسالة مستقلة. التجميع **قبل** AI (ويُعاد تطبيقه بعده بالتغطية/الإصدارات).
2. **ما القواعد التي تحدد انتماء الرسائل لبعضها؟** §4: R1 (ألبوم مزوّد)، R2 (قرار تاجر قبول صريح)، R3 (توسعة ألبوم بالحزمة) كقواعد ملزمة؛ R4 (نافذة 10ث/10د، نفس المرسل) وR6 (استمرارية/وسائط-بعد-عرض) اقتراحات مراجعة فقط؛ R5 reply الوحيدة القابلة للأتمتة — معطّلة بالقراءة الخاطئة للسياق؛ sender/group/scope شروط حراسة لا تجميع؛ timestamp ترتيب فقط؛ message ID مرجع فقط؛ لا «إغلاق حزمة بالسكوت» في الكود.
3. **أين يمكن أن تنفصل رسائل المنتج الواحد؟** §8 — أخطرها: نص/صور مستقلة بلا ألبوم ولا رد (الحالة اليومية)، والنص اللاحق للألبوم، وأي قطعتين عبر حاجز 10 دقائق، والقراءة النصية السابقة لاكتمال الألبوم.
4. **أين يمكن أن تختلط منتجات مختلفة؟** §9 — ألبوم منتجين؛ قبول خاطئ يدمج مكوّنين مع توسعة ألبوم؛ عضو ثالث يقبل مكوّنين مرفوضين زوجيًا؛ (ومع إصلاح C2: رد على رسالة عرض قديم).
5. **هل التجميع يحدث قبل AI أم بعده؟** **قبله على مستوى القراءة** (الحزمة والصور تُقرأ معًا في نداء واحد)؛ **وبعده/أثناءه** على مستوى الكتابة (supersede + reopen/version chains عند نمو الحزمة أو قرار جديد). ليس «تجميع لاحق».
6. **ما البيانات التي تصل فعليًا إلى Extraction Batch؟** §3 — نصوص الأعضاء ≤6000 حرف + حتى 3 صور (بعد ترميز ≤1024px) مع ترقيم محلي «1..N» ومراجع reply المحلية فقط ومؤشر زمني؛ لا أسماء/هواتف/كتالوج/workspace؛ `workspaceCountry` سياق تسوية بعدي لا للنموذج.

---

## 12. أولويات الإصلاح المقترحة (من الأعلى أثرًا)

| # | الإجراء | النوع | الأثر |
|---|---|---|---|
| 1 | قراءة متداخلة لـcontextInfo (إصلاح C2) | كود (سطر+test) | يحيي R5/auto-accept/انتظار المراجعة |
| 2 | debounce `nextRunAt=now+BUNDLE_SILENCE_MS` + إعادة الجدولة على أي رسالة بنفس (group,sender) | كود (تغيير 1–2 سطر في الإدراج + اختبارات) | نص+صور تُقرأ مرة واحدة دون تاجر |
| 3 | مخرج فشل صريح لجمود waiting_media (C5) + sweep مشروط `expected unmet` | كود صغير | إنهاء الانتظار الأبدي |
| 4 | dead-letter بعد 8 محاولات + تسجيل سبب دائم للتسليم (C6) | كود صغير | إيقاف الإعادة اللانهائية |
| 5 | تحديث HOW_IT_WORKS ومسح الدوال الميتة أو تفعيلها (C3) | اليوم/قرار منتج | وثائق صادقة |
| 6 | productAutoExtract: عقد واحد (منع jobs عند false أو تعديل الوثيقة) (C7) | قرار منتج | كلفة/خصوصية |
| 7 | فاصل ترتيب ثانٍ + اختصار edges القديمة | اليوم | نظافة |
| 8 | مقاييس: نسبة المجموعات المكتملة بحزمة واحدة، عدد «بطاقتـي منتج واحد»، عدد waiting_association | اليوم | قياس الفشل لا التخمين |

---

## 13. حدود هذه النتائج

- التأكيد **من الكود** وليس من بيانات الإنتاج: "C" تعني «سلوك مؤكد في الكود»، لا «هذا يتكرر 1000 مرة/يوم». توفر الحالات في الحساب الحقيقي يحتاج استعلام قراءة على Supabase (لم أُجرِه).
- شكل حمولة Evolution الحقيقي استُدلّ عليه من اختبارات المستودع وحده (`whatsapp-groups.test.mjs`, `product-extraction*.test.mjs`) — لو أن Evolution تُسطّح contextInfo في المستوى الأعلى لعملاء معينين (بعض بوابات)، لنطاق إصلاح C2 (ويواصل العمل دون ضرر).
- مسارات DMs والنشر والردود الآلية خارج النطاق ما عدا موضعها من خريطة المسار.
