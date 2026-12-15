import assert from "node:assert/strict";
import test from "node:test";
import {
  BUNDLE_FUNCTION_WORDS,
  BUNDLE_GENERIC_TOKENS,
  distinctiveProductTokens,
  extractProductIdentifiers,
  findWhatsAppAssociationSuggestions,
  findWhatsAppProductBundleSuggestions,
  hasConflictingProductModels,
  hasPendingWhatsAppSuggestionMedia,
  hasWhatsAppSuggestionMedia,
  offerConflict,
  productIdentityTokens,
  selectAutoAcceptableProductBundleSuggestions,
} from "./whatsapp-association-suggestions.ts";

function message(overrides) {
  return {
    remoteMessageId: `remote-${overrides.id}`,
    senderId: "967770000001@s.whatsapp.net",
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: "2026-12-08T10:00:00.000Z",
    createdAt: "2026-12-08T10:00:00.000Z",
    replyToRemoteId: null,
    mediaCount: 0,
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "120363000000000001@g.us",
    ...overrides,
  };
}

test("hasWhatsAppSuggestionMedia ignores pending/failed rows when storedMediaCount is tracked", () => {
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({ id: "m1", mediaAvailable: true, mediaCount: 2, storedMediaCount: 0, pendingMediaCount: 2 }),
    ),
    false,
  );
  assert.equal(
    hasPendingWhatsAppSuggestionMedia(
      message({ id: "m1", mediaAvailable: true, mediaCount: 2, storedMediaCount: 0, pendingMediaCount: 2 }),
    ),
    true,
  );
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({ id: "m2", mediaAvailable: true, mediaCount: 2, storedMediaCount: 1 }),
    ),
    true,
  );
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({ id: "m3", mediaAvailable: true, mediaCount: 1 }),
    ),
    true,
  );
});

test("findWhatsAppAssociationSuggestions links same-sender reply within window and isolates DMs/groups", () => {
  const source = message({
    id: "text-1",
    remoteMessageId: "wa-text-1",
    textBody: "ساعة ذكية مقاومة للماء السعر 15000 ريال",
    messageTimestamp: "2026-12-08T10:00:00.000Z",
  });
  const replyPhoto = message({
    id: "photo-1",
    remoteMessageId: "wa-photo-1",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: "2026-12-08T10:00:05.000Z",
  });
  const dmPhoto = message({
    id: "photo-dm",
    remoteMessageId: "wa-photo-dm",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    groupId: null,
  });
  const unstoredPhoto = message({
    id: "photo-pending",
    remoteMessageId: "wa-photo-pending",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 0,
    pendingMediaCount: 1,
  });

  const suggestionsMap = findWhatsAppAssociationSuggestions([
    source,
    replyPhoto,
    dmPhoto,
    unstoredPhoto,
  ]);
  const suggestions = suggestionsMap.get("text-1") ?? [];
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0]?.sourceMessageId, "text-1");
  assert.equal(suggestions[0]?.candidateMessageId, "photo-1");
  assert.equal(suggestions[0]?.candidateMediaCount, 1);
});

test("extractProductIdentifiers & hasConflictingProductModels distinguish model codes", () => {
  const ids = extractProductIdentifiers("هاتف iPhone 15 Pro Max كود DL-5420");
  assert.ok(ids.models.has("family:iphone:15:max:pro"));
  assert.ok(ids.skus.has("code:dl-5420"));
  assert.equal(
    hasConflictingProductModels("iPhone 15 Pro Max", "iPhone 14 Pro"),
    true,
  );
  assert.equal(
    hasConflictingProductModels("iPhone 15 Pro", "iPhone 15 Pro شاحن أصلي"),
    false,
  );
});

test("findWhatsAppProductBundleSuggestions matches confirmed albums and blocks conflicting models", () => {
  const albumText = message({
    id: "m-text",
    remoteMessageId: "wa-1",
    textBody: "هاتف سامسونج Galaxy S24 Ultra ذاكرة 256GB ضمان الوكيل السعر 220000 ريال",
    messageTimestamp: "2026-12-08T10:00:00.000Z",
    mediaGroupId: null,
    mediaGroupSource: null,
  });
  const albumImage = message({
    id: "m-img",
    remoteMessageId: "wa-2",
    replyToRemoteId: "wa-1",
    mediaAvailable: true,
    mediaCount: 2,
    storedMediaCount: 2,
    messageTimestamp: "2026-12-08T10:00:02.000Z",
    mediaGroupId: "album-1",
    mediaGroupSource: "whatsapp_album",
  });
  const conflictingImage = message({
    id: "m-conflict",
    remoteMessageId: "wa-3",
    caption: "Galaxy S23 مستعمل 150000 ريال",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: "2026-12-08T10:00:04.000Z",
  });

  const bundlesMap = findWhatsAppProductBundleSuggestions([
    albumText,
    albumImage,
    conflictingImage,
  ]);
  const bundleList = bundlesMap.get("m-text") ?? [];
  assert.ok(bundleList.some((s) => s.candidateMessageId === "m-img"));
  assert.equal(
    bundleList.some((s) => s.candidateMessageId === "m-conflict"),
    false,
  );

  const autoAccepted = selectAutoAcceptableProductBundleSuggestions(bundlesMap);
  assert.ok(autoAccepted.some((s) => s.candidateMessageId === "m-img"));
});

const offerPart = (id, seconds, fields) => message({
  id, messageTimestamp: new Date(1700000000000 + seconds * 1000).toISOString(), ...fields,
});
const storedPhoto = { mediaAvailable: true, mediaCount: 1, storedMediaCount: 1 };
const albumPhoto = { ...storedPhoto, mediaGroupId: 'confirmed', mediaGroupSource: 'protocol_association' };
const offer = offerPart('offer', 0, { textBody: 'قاعدة ثلاجة عمودين بسعر 4000 ريال' });

test('a closed offer detail can bridge an album; another product or question cannot', () => {
  for (const [textBody, expected] of [['متوفر بالجملة', 1], ['ضمان سنة', 1], ['السعر 5000 ريال', 0], ['متوفر جهاز تبريد آخر', 0], ['متوفر؟', 0]]) {
    const proposals = findWhatsAppProductBundleSuggestions([
      offer, offerPart('detail', 10, {textBody}), offerPart('photo', 30, albumPhoto),
    ]);
    const accepted = selectAutoAcceptableProductBundleSuggestions(proposals);
    assert.equal(accepted.length, expected, textBody);
    if (expected) assert.equal(accepted[0].candidateMessageId, 'photo');
  }
});

test('a visual veto on any album sibling also stops the proximity worker', () => {
  const proposals = findWhatsAppProductBundleSuggestions([
    offer, offerPart('p1', 20, albumPhoto), offerPart('p2', 21, albumPhoto),
  ], undefined, new Set(['p2']));
  assert.equal(proposals.get('offer')[0].evidence.note, 'vision_conflict');
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(proposals), []);
});

test('five loose photos followed by a description form a reviewable star, not a chain', () => {
  const photos = Array.from({length: 5}, (_, i) => offerPart(`p${i}`, i - 7, storedPhoto));
  const proposals = findWhatsAppProductBundleSuggestions([offer, ...photos]);
  assert.deepEqual([...proposals.keys()], ['offer']);
  assert.deepEqual(proposals.get('offer').map((s) => s.candidateMessageId).sort(), photos.map((m) => m.id));
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(proposals), []);
});

test('review score decays and only a matching identifier extends descriptive context', () => {
  const score = (s) => findWhatsAppProductBundleSuggestions([offer, offerPart('photo', s, storedPhoto)]).get('offer')[0].evidence.confidence;
  assert.ok(score(20) > score(120));
  assert.equal(findWhatsAppProductBundleSuggestions([offer, offerPart("photo", 500, storedPhoto)]).size, 0);
  const followUp = (seconds, code) => findWhatsAppProductBundleSuggestions([
    offerPart('first', 0, {textBody: 'مشط كهربائي ماركة dSP موديل DSP-450 بقدرة 37 وات'}),
    offerPart('second', seconds, {textBody: `متوفر الآن بلون جديد كود ${code}`}),
  ]);
  assert.equal(followUp(4000, 'DSP-450').get('first')[0].evidence.autoAcceptable, false);
  assert.equal(followUp(4000, 'DSP-451').size, 0);
  assert.equal(followUp(7201, 'DSP-450').size, 0);
});

test("Yemeni price corrections block auto-linking across number and currency spellings", async () => {
  const { conflictingOfferPrices } = await import('./whatsapp-association-suggestions.ts');
  for (const price of ['4000 YER', '٤٠٠٠ ر.ي', '٤٬٠٠٠ ريال يمني', '4 ألف', '4000 يمني', '4000 yer']) {
    assert.equal(conflictingOfferPrices([price, 'السعر 5000 ريال']), true, price);
    assert.equal(conflictingOfferPrices([price, 'السعر 4000 ريال']), false, price);
    const rows = [message({id:'a',textBody:`قاعدة ثلاجة عمودين بسعر ${price}`}),
      message({id:'b',textBody:'السعر 5000 ريال'}),
      message({id:'c',mediaAvailable:true,mediaCount:1,mediaGroupId:'alb',mediaGroupSource:'protocol_association'})];
    assert.equal(selectAutoAcceptableProductBundleSuggestions(findWhatsAppProductBundleSuggestions(rows)).length,0);
  }
  assert.equal(conflictingOfferPrices(['4000 YER','السعر 25 SAR']),false);
});

test('twenty loose images stay review-only under one ad in either order', () => {
  const photos = Array.from({length:20},(_,i)=>message({id:`img-${i}`,mediaAvailable:true,mediaCount:1}));
  for (const id of ['a','z']) {
    const results=findWhatsAppProductBundleSuggestions([...photos,message({id,textBody:'قاعدة ثلاجة عمودين بسعر 4000 ريال'})]);
    assert.equal(results.get(id).length,20);
    assert.equal(selectAutoAcceptableProductBundleSuggestions(results).length,0);
  }
});

test('a same-supplier reply cannot override conflicting offer data', () => {
  for (const caption of ['حذاء رياضي أديداس مقاس 42 السعر 15000 ريال', 'هاتف سامسونج Galaxy A35 السعر 95000 ريال', 'السعر ٨٥٠٠ ريال']) {
    const source = {...offer, remoteMessageId:'origin',textBody:'هاتف سامسونج Galaxy A55 ذاكرة 256 جيجا السعر 95000 ريال'};
    const reply = offerPart('photo', 5, {...storedPhoto, replyToRemoteId:'origin',caption});
    const item = findWhatsAppProductBundleSuggestions([source,reply]).get('offer')[0];
    assert.equal(item.evidence.autoAcceptable,false);
    assert.ok(item.evidence.note);
  }
});

test('specifications and ambiguous numbers cannot contradict an explicit model', () => {
  for (const value of ['6800 RPM','٦٨٠٠ دورة','IPX5','90MIN','2026','600mAh','6800','1500 واط','20×30 سم']) {
    assert.equal(hasConflictingProductModels(value,'DSP موديل 60823'),false,value);
  }
  assert.equal(hasConflictingProductModels('DSP موديل ٦٠٨٢٤','DSP موديل 60823'),true);
  assert.equal(hasConflictingProductModels('SK-7020','SK-7021'),true);
  assert.equal(hasConflictingProductModels('SK-7020','SK7020'),false);
  assert.equal(hasConflictingProductModels('DSP 2026','DSP 60823'),false);
});

test('a supplier correction points to one clear offer for review only',()=>{
  const ad=message({id:'ad',textBody:'شريط لاصق شفاف قوي السعر 900 ريال'});
  const correction=message({id:'price',textBody:'تعديل السعر الأصلي ب1000 العادي 700',messageTimestamp:'2026-12-08T10:00:20Z'});
  const matches=findWhatsAppProductBundleSuggestions([ad,correction]);
  assert.equal(matches.get('ad')?.[0].evidence.note,'price_conflict');
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(matches),[]);
  assert.equal(findWhatsAppProductBundleSuggestions([ad,{...correction,senderId:'967770000002@s.whatsapp.net'}]).size,0);
});

test('SHEIN prices do not contradict printed clothing SKU B536',()=>{
  assert.equal(hasConflictingProductModels('M XL B536','فستان سهره مخمل SHEIN المقاسات في الصوره\nالسعر 3000\n9000 جنوبي\n21 ريال سعودي'),false);
});

test('missing declared attachments block proximity even without vision and cannot be filled by another group', () => {
  const first = offerPart('p1',20,{...albumPhoto,mediaGroupExpectedCount:2});
  const other = offerPart('p2',21,{...albumPhoto,groupId:'different'});
  const partial = findWhatsAppProductBundleSuggestions([offer,first,other]);
  assert.equal(partial.get('offer')[0].evidence.note,'incomplete_album');
  assert.equal(partial.get('offer')[0].evidence.rule,'unambiguous_album');
  assert.equal(partial.get('offer')[0].evidence.autoAcceptable,false);
  assert.equal(partial.get('offer')[0].evidence.confidence,0.35);
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(partial),[]);
  const complete = findWhatsAppProductBundleSuggestions([offer,first,offerPart('p2',21,albumPhoto)]);
  assert.equal(selectAutoAcceptableProductBundleSuggestions(complete).length,1);
  const visionBlocked = findWhatsAppProductBundleSuggestions([offer,first,offerPart('p2',21,albumPhoto)],undefined,new Set(['p1']));
  assert.equal(visionBlocked.get('offer')[0].evidence.note,'vision_conflict');
  assert.equal(visionBlocked.get('offer')[0].evidence.rule,'vision');
});

test('generic and function token sets stay canonical and free of slash typos', () => {
  for (const token of BUNDLE_GENERIC_TOKENS) {
    assert.equal(token.includes('/'), false, `Unexpected slash in generic token: ${token}`);
    assert.deepEqual([...distinctiveProductTokens(token)], [], `Generic token bypassed filter: ${token}`);
  }
  for (const token of BUNDLE_FUNCTION_WORDS) {
    assert.deepEqual([...productIdentityTokens(token)], [], `Function token bypassed filter: ${token}`);
  }
});

test('CTA boilerplate, energy word, and Arabic S-series alias do not cause false lexical links', () => {
  const mirrorTokens = productIdentityTokens('مرآية واحدة وتغنيك عن 5 قطع! مرآة أرضية كاملة بطول 165×30 سم واتس اطلبها قبل نفاد الكمية');
  const speakerTokens = productIdentityTokens('خلي غرفتك تنبض بالموسيقى سماعة MY-2593 واتس اطلبها قبل نفاد الكمية');
  assert.deepEqual([...mirrorTokens].filter((t) => speakerTokens.has(t)), []);

  const heaterTokens = productIdentityTokens('سخان المياه الكهربائي الفوري موديل RX-021 طاقة');
  const diffuserTokens = productIdentityTokens('فواحه بطاقه بشكل طائره تشتغل بطاقه الشمسيه');
  assert.deepEqual([...heaterTokens].filter((t) => diffuserTokens.has(t)), []);

  const s25 = 'اسس 25 عادي وكاله زيروووووو ذاكرة 128 رام 12';
  const s21 = 'اسس 21 اف اي وكاله مشرخ فقط ذاكرة 128 رام 6';
  assert.ok(extractProductIdentifiers(s25).models.has('family:s:25'));
  assert.ok(extractProductIdentifiers(s21).models.has('family:s:21:fe'));
  assert.equal(offerConflict(s25, s21), 'model_conflict');
  assert.equal(productIdentityTokens(s25).has('كاله'), false);
  assert.equal(productIdentityTokens(s21).has('كاله'), false);
});
