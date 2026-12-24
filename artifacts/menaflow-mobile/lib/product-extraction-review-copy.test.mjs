import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";

/**
 * Drift gate between the review queue's three slices and the server that lists
 * them.
 *
 * The mobile modules import `@workspace/api-client-react`, so they cannot be
 * imported from a node test; the convention here is to read the sources instead.
 * What this protects is narrow and concrete: a filter chip that sends a value the
 * server rejects turns the whole review tab into a 400, and a badge that counts
 * the wrong rows tells the merchant they owe decisions they do not owe.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, "../../api-server/src");
const read = (...parts) => readFileSync(path.resolve(here, ...parts), "utf8");

const serverPolicy = readFileSync(
  path.join(serverRoot, "lib/product-extraction-list-policy.ts"),
  "utf8",
);
const serverRoute = readFileSync(
  path.join(serverRoot, "routes/product-extractions.ts"),
  "utf8",
);
/**
 * `lib/api-spec/openapi.yaml` is now where the client's unions come from: the
 * mobile module imports the generated client, which is built from this file. So
 * the drift that matters is between the server's policy and the contract — the
 * contract-to-client link is already gated by `codegen` reporting NO DRIFT, and
 * the client-to-module link by the TypeScript build.
 */
const contract = readFileSync(
  path.resolve(here, "../../../lib/api-spec/openapi.yaml"),
  "utf8",
);
const mobileClient = read("product-catalog-api.ts");
const mobileScreen = [
  read("../components/products/ProductCatalogScreen.tsx"),
  read("../components/products/ConnectedAccountsScanPanel.tsx"),
  read("../components/products/product-catalog-helpers.ts"),
].join("\n");
const mobileCatalogTabs = read("../components/products/ProductCatalogTabs.tsx");
const mobileReviewParts = read(
  "../components/products/ProductExtractionReviewParts.tsx",
);
const mobileQueueStrip = read(
  "../components/products/ProductExtractionQueueStrip.tsx",
);

test("WhatsApp product entry opens the source groups instead of bulk AI extraction", () => {
  assert.match(mobileScreen, /اختيار رسائل واتساب/);
  assert.match(mobileScreen, /router\.push\("\/\(tabs\)\/more\/sources"\)/);
  assert.doesNotMatch(mobileScreen, /analyzeWhatsAppMessages\.mutate\(\)/);
});

/** Quoted string literals inside a captured TypeScript fragment. */
function literals(fragment) {
  return [...fragment.matchAll(/"([^"]+)"/g)].map(([, value]) => value);
}

/** The text of one `paths` entry, from its key to the next path key. */
function pathBlock(path) {
  const start = contract.indexOf(`\n  ${path}:\n`);
  assert.ok(start !== -1, `the contract must document ${path}`);
  const rest = contract.slice(start + 1);
  const end = rest.indexOf("\n  /");
  return end === -1 ? rest : rest.slice(0, end);
}

/** The text of one named schema, from its key to the next schema key. */
function schemaBlock(name) {
  const start = contract.indexOf(`\n    ${name}:\n`);
  assert.ok(start !== -1, `the contract must define ${name}`);
  const rest = contract.slice(start + 1);
  const end = rest.search(/\n    [A-Za-z][A-Za-z0-9]*:\n/);
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * The items of a list under `key:` inside a fragment, whether the YAML writes it
 * as a block list or in flow style (`[a, b]`).
 */
function listItems(fragment, key) {
  const flow = new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`).exec(fragment);
  if (flow) {
    return flow[1]
      .split(",")
      .map((value) => value.trim().replace(/^["']|["']$/g, ""));
  }
  // The last item of a sliced block has no trailing newline, so add one.
  const match = new RegExp(`${key}:\\s*\\n((?:\\s+-[^\\n]*\\n)+)`).exec(
    `${fragment}\n`,
  );
  assert.ok(match, `could not find a ${key} list`);
  return [...match[1].matchAll(/-\s+(.+)$/gm)].map(([, value]) =>
    value.trim().replace(/^["']|["']$/g, ""),
  );
}

/**
 * The columns of one `pgTable` in the Drizzle schema, by their TypeScript property
 * names — which are the keys the row is serialised with.
 */
function tableColumns(table) {
  const schema = readFileSync(
    path.resolve(here, "../../../lib/db/src/schema/products.ts"),
    "utf8",
  );
  const start = schema.indexOf(`export const ${table} = pgTable`);
  assert.ok(start !== -1, `the schema must define ${table}`);
  const block = schema.slice(start).split("\n);")[0];
  const columns = [...block.matchAll(/^ {4}([a-zA-Z_][A-Za-z0-9_]*):/gm)].map(
    ([, name]) => name,
  );
  assert.ok(columns.length > 5, `parsed ${columns.length} columns of ${table}`);
  return columns;
}

/** The top-level property names of one schema in the contract. */
function contractProperties(name) {
  const block = schemaBlock(name);
  const lines = block.split("\n");
  const start = lines.findIndex((line) => line === "      properties:");
  assert.ok(start !== -1, `${name} must declare properties`);
  const names = [];
  for (const line of lines.slice(start + 1)) {
    if (/^      \S/.test(line)) break; // left the properties block
    const match = /^        ([a-zA-Z_][A-Za-z0-9_]*):$/.exec(line);
    if (match) names.push(match[1]);
  }
  assert.ok(names.length > 5, `parsed ${names.length} properties of ${name}`);
  return names;
}

/**
 * A response built as `{...row, ...extras}` can only ever carry the row's columns
 * plus those extras. Documenting anything else describes a field that is never on
 * the wire, and the compiler will not object — the client just reads `undefined`
 * forever. That is how `evidenceSpans` and `confidenceReasons` both sat in the
 * contract as optional fields nothing ever sent.
 */
function assertDocumentedFieldsExist(type, table, extras) {
  const sendable = new Set([...tableColumns(table), ...extras]);
  const phantom = contractProperties(type).filter(
    (name) => !sendable.has(name),
  );
  assert.deepEqual(
    phantom,
    [],
    `${type} documents fields the server never sends: ${phantom.join(", ")}`,
  );
}

test("a media upload is sendable by the generated client", () => {
  // Three things have to agree or every upload 400s: the content type the
  // contract declares (which a code generator pins as a literal), the content
  // types the server's raw parser accepts, and the parameter that carries the
  // real type. It broke once — the contract said `image/*`, the server's
  // `typeis` filter treats a wildcard as a literal type, so the generated client
  // could never upload anything.
  const media = pathBlock("/social/products/media");
  const contentTypes = [
    ...media.matchAll(/^          ([a-z]+\/[a-z*+-]+):$/gm),
  ].map(([, type]) => type);
  assert.deepEqual(
    contentTypes,
    ["application/octet-stream"],
    "the contract must declare exactly one concrete content type",
  );
  assert.ok(
    media.includes("name: mediaType"),
    "the contract must offer a parameter to carry the real type",
  );

  const route = readFileSync(
    path.join(serverRoot, "routes/product-media.ts"),
    "utf8",
  );
  assert.ok(
    route.includes('"application/octet-stream"'),
    "the server must accept the content type the contract declares",
  );

  assert.ok(
    mobileClient.includes("{ mediaType: asset.mimeType }"),
    "the client must send the real type alongside the octet-stream body",
  );
});

test("the documented suggestion shape is what the route actually spreads", () => {
  assertDocumentedFieldsExist(
    "ProductExtractionSuggestion",
    "productExtractionSuggestions",
    [
      "sources",
      "sourceMediaPreviewsComplete",
      "missingFields",
      "missingFieldMessages",
      "possibleDuplicateProducts",
      // Derived beside the row, in the server's words: the mobile card reads it,
      // and `mediaState` alone is a column the merchant cannot interpret.
      "mediaStateMessage",
      // The album's own ending and the sentence for it. Both are derived, not
      // columns: the raw `album_completion` lives inside `extractedData`, which
      // the contract deliberately treats as diagnostics.
      "albumCompletion",
      "albumCompletionMessage",
      // The review rule itself, computed once on the server: why the row is
      // waiting, and whether one tap may create the draft.
      "reviewReasons",
      "canQuickApprove",
      "canBulkApprove",
      // Resolved beside the row during persistence: the primary sender's
      // workspace supplier, every ranked match candidate, and the supplier
      // offers observed for the suggestion or its created products.
      "supplier",
      "matchCandidates",
      "supplierOffers",
      // The accepted bundle behind the reading, resolved through the single
      // grouping authority so the card can split mixed photos. Derived, not
      // a column: the row stores only its extraction `groupKey`.
      "bundleId",
      "bundleMemberIds",
    ],
  );
});

test("the documented catalog product shape is what the route actually spreads", () => {
  assertDocumentedFieldsExist("CatalogProduct", "products", [
    "mediaPreviews",
    "postIds",
    "missingFields",
    "missingFieldMessages",
    "publicationBlockers",
    "publicationBlockerMessages",
    "publicationBlocked",
    "advisoryFields",
    "publicationHistory",
    // The price as the merchant reads it, and the exact text a post will carry.
    "priceLabel",
    // Margin, computed on the server so no surface can disagree about it.
    "marginLabel",
    "marginPercent",
    "publicationText",
    // Server-resolved supplier provenance attached by the catalog response:
    // the product's supplier summary and the offer its price came from.
    "supplier",
    "preferredOffer",
  ]);
});

function captured(source, pattern, label) {
  const match = pattern.exec(source);
  assert.ok(match, `could not find ${label}`);
  return match[1];
}

test("the classification values the app sends are the ones the server accepts", () => {
  const server = literals(
    captured(
      serverPolicy,
      /const CLASSIFICATIONS = \[([^\]]*)\]/,
      "server CLASSIFICATIONS",
    ),
  );
  const client = listItems(
    pathBlock("/social/products/whatsapp-extractions").split(
      "- name: status",
    )[0],
    "enum",
  );
  assert.deepEqual(server, ["product", "not_product"]);
  assert.deepEqual([...client].sort(), [...server].sort());
});

test("the status values the app sends are the ones the server accepts", () => {
  const server = literals(
    captured(
      serverPolicy,
      /const PRODUCT_EXTRACTION_LIST_STATUSES = \[([^\]]*)\]/,
      "server PRODUCT_EXTRACTION_LIST_STATUSES",
    ),
  );
  const statusParam = pathBlock("/social/products/whatsapp-extractions")
    .split("- name: status")[1]
    .split("- name:")[0];
  const client = listItems(statusParam, "enum");
  assert.deepEqual(server, [
    "review",
    "draft_created",
    "possible_duplicate",
    "update_proposed",
    "accepted_update",
    "rejected_update",
    "superseded",
    "dismissed",
  ]);
  assert.deepEqual([...client].sort(), [...server].sort());
});

test("dismissed can be explicitly requested for recovery", () => {
  const statusParam = pathBlock("/social/products/whatsapp-extractions")
    .split("- name: status")[1]
    .split("- name:")[0];
  assert.ok(listItems(statusParam, "enum").includes("dismissed"));
  assert.ok(serverRoute.includes('listQuery.statuses.includes("dismissed")'));
});

test("an unknown filter is rejected, not silently widened", () => {
  assert.ok(
    serverRoute.includes("res.status(400).json({ error: listQuery.error })"),
    "the list route must answer 400 for a filter it cannot honour",
  );
});

test("each slice asks the server for exactly its own rows", () => {
  const definitions = captured(
    mobileCatalogTabs,
    /const extractionFilterDefinitions[\s\S]*?= (\[[\s\S]*?\n\];)/,
    "extractionFilterDefinitions",
  );
  const slices = definitions
    .split(/\n  \},\n/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.includes("id: "));
  assert.equal(
    slices.length,
    5,
    "the review queue includes recoverable dismissed items",
  );
  assert.ok(
    slices
      .find((slice) => slice.includes('id: "dismissed"'))
      ?.includes('statuses: ["dismissed"]'),
  );

  const pending = slices.find((slice) => slice.includes('"pending"'));
  assert.ok(pending, "a pending slice");
  assert.ok(pending.includes('classification: "product"'));
  assert.ok(pending.includes('statuses: ["review", "possible_duplicate"]'));

  const processed = slices.find((slice) => slice.includes('"processed"'));
  assert.ok(processed, "a processed slice");
  assert.ok(
    !processed.includes('"possible_duplicate"'),
    "unresolved matches belong to review",
  );
  assert.ok(
    processed.includes('"update_proposed"') &&
      processed.includes('"accepted_update"') &&
      processed.includes('"rejected_update"') &&
      processed.includes('"superseded"'),
    "processed rows include every update outcome",
  );
  const updates = slices.find((slice) => slice.includes('"updates"'));
  assert.ok(updates, "an update-proposals slice");
  assert.ok(updates.includes('"update_proposed"'));
  assert.ok(
    !processed.includes("classification"),
    "processed suggestions are counted of either classification",
  );

  const notProduct = slices.find((slice) => slice.includes('"not_product"'));
  assert.ok(notProduct, "a not_product slice");
  assert.ok(notProduct.includes('classification: "not_product"'));
});

test("the badge counts review work, not every row the queue holds", () => {
  assert.ok(
    mobileScreen.includes("badgeCounts.pendingProductReview") &&
      mobileScreen.includes("badgeCounts.possibleDuplicate") &&
      mobileScreen.includes("badgeCounts.updateProposed"),
    "the button badge must come from the server's actionable counts",
  );
  assert.ok(
    !mobileScreen.includes(
      "extractionSuggestions.length + (candidates.data?.length ?? 0)",
    ),
    "scanned post candidates are a different list and must not inflate the badge",
  );
  // Counts are taken from the first page, so they describe the whole queue
  // rather than only the rows loaded so far.
  assert.ok(mobileScreen.includes("extractionPages[0]?.suggestionCounts"));
});

test("the queue is paged on the server, so it is not capped at one page", () => {
  assert.ok(mobileScreen.includes("useInfiniteQuery({"));
  assert.ok(mobileScreen.includes("initialPageParam: 0"));
  assert.ok(
    mobileScreen.includes(
      "getNextPageParam: (lastPage) => lastPage.pagination.nextOffset",
    ),
  );
  assert.ok(mobileScreen.includes("limit: PRODUCT_EXTRACTION_PAGE_SIZE"));
  assert.ok(mobileScreen.includes("offset: pageParam"));
  assert.ok(
    mobileScreen.includes("extractionPagination.nextOffset !== null"),
    "there must be a way to reach the rows after the first page",
  );
});

test("the app's page size is inside the server's bound", () => {
  const client = Number(
    captured(
      mobileClient,
      /export const PRODUCT_EXTRACTION_PAGE_SIZE = (\d+);/,
      "client page size",
    ),
  );
  const server = Number(
    captured(
      serverPolicy,
      /export const PRODUCT_EXTRACTION_LIST_MAX_LIMIT = (\d+);/,
      "server max limit",
    ),
  );
  assert.ok(client > 0 && client <= server, `${client} must fit in ${server}`);
});

test("the rejected-message slice says what it is, so it is not read as a failure", () => {
  assert.ok(mobileScreen.includes("NOT_PRODUCT_FILTER_NOTE"));
  assert.ok(
    mobileScreen.includes("وليست عمل مراجعة"),
    "the note must say these rows are not review work",
  );
});

test("messages with nothing readable are counted and explained", () => {
  // Their jobs complete, so no other counter mentions them: six such messages sat
  // on the live workspace with nothing on screen to say where they went.
  assert.ok(
    listItems(schemaBlock("ProductExtractionQueueCounts"), "required").includes(
      "noText",
    ),
    "the contract's queue counters must include noText",
  );
  assert.ok(mobileClient.includes("noText: 0,"));
  assert.ok(mobileQueueStrip.includes("counts.noText > 0"));
  assert.ok(
    mobileQueueStrip.includes("بلا نص مقروء"),
    "the strip must say why nothing was extracted",
  );
  assert.ok(
    mobileQueueStrip.includes("اكتب وصف المنتج مع الصورة"),
    "and what the merchant can do about it",
  );
  assert.ok(
    serverRoute.includes(
      'eq(whatsappProductExtractionJobs.lastError, "PRODUCT_TEXT_REQUIRED")',
    ),
  );
});

test("source-linked results stay in a separate section with explicit review", () => {
  assert.ok(mobileScreen.includes("نتائج الرسالة المحددة"));
  assert.match(
    mobileScreen,
    /expanded\s*\?\s*renderExtractionCard\(suggestion,\s*false\)\s*:\s*null/,
  );
  /*
   * The queue is a virtualized list, not a `.map` inside the page's ScrollView:
   * search, sort and «وصل اليوم» filter what is already loaded (the server has
   * no text search), and the list mounts the rows the merchant can see.
   */
  assert.match(mobileScreen, /const reviewVisibleSuggestions = useMemo/);
  assert.match(
    mobileScreen,
    /renderItem=\{\(\{ item \}\) => renderReviewRow\(item\)\}/,
  );
  assert.match(mobileScreen, /ListHeaderComponent=/);
  assert.match(mobileScreen, /ListFooterComponent=/);
  assert.match(mobileScreen, /data=\{reviewListData\}/);
  // Cards are rows now; only id lists are still mapped.
  assert.doesNotMatch(
    mobileScreen,
    /reviewVisibleSuggestions\.map\(\(suggestion\)/,
  );
  assert.ok(mobileScreen.includes("<ProductReviewSummaryCard"));
  assert.doesNotMatch(
    mobileScreen,
    /autoOpenedTargetSuggestionRef|extractionsForDisplay/,
  );
});

test("refresh errors preserve loaded catalog and review lists", () => {
  const screen = read("../components/products/ProductCatalogScreen.tsx");
  for (const query of ["catalog", "extractions"]) {
    assert.match(
      screen,
      new RegExp(`${query}\\.isRefetchError && ${query}\\.data !== undefined`),
    );
    assert.match(
      screen,
      new RegExp(`${query}\\.isError && ${query}\\.data === undefined`),
    );
  }
});

test("catalog review entry uses a separate workspace-scoped badge and dedicated route", () => {
  assert.match(
    mobileScreen,
    /queryKey: \["product-review-badge", userId \?\? "local", activeWorkspaceId\]/,
  );
  assert.match(mobileScreen, /!reviewScreen\s*&&\s*scopeReady/);
  assert.match(mobileScreen, /router\.push\("\/product-review"\)/);
  assert.match(mobileScreen, /router\.replace\("\/\(tabs\)\/products"\)/);
  assert.doesNotMatch(mobileScreen, /<CatalogTabs\s+primary/);
  assert.match(read("../app/product-review.tsx"), /reviewScreen/);
});

test("message and report entry points pass context to the review screen", () => {
  const sources = read("../components/sources/SourcesScreen.tsx");
  const reports = read("../components/reports/ReportsScreen.tsx");
  assert.match(sources, /pathname: "\/product-review"/);
  assert.match(sources, /sourceMessageId: messageId/);
  assert.match(sources, /reviewRequestId: randomUUID\(\)/);
  assert.match(reports, /pathname: "\/product-review"/);
  assert.match(reports, /proposalStatus: "accepted"/);
  assert.match(
    mobileScreen,
    /\[\s*reviewScreen,\s*filter,\s*sourceMessageId,\s*groupSourceMessageIds,\s*reviewRequestId,?\s*\]/,
  );
});

test("bulk dismissal retains individual results and failed selections", () => {
  assert.match(mobileScreen, /Promise\.allSettled\(\s*suggestionIds\.map/);
  assert.match(mobileScreen, /setSelectedSuggestionIds\(new Set\(failed\)\)/);
  assert.match(mobileScreen, /bulkDismissResults\.map/);
});

test("editing an extraction opens the product workspace with card answers and without creating a draft first", () => {
  assert.match(
    mobileScreen,
    /onCreateDraft=\{\(answers\) =>\s*openExtractionEditor\(suggestion, null, true, undefined, answers\)/,
  );
  assert.match(mobileScreen, /stageProductEditorSeed/);
  assert.match(mobileScreen, /extractionPossibleDuplicate: possibleDuplicate/);
  assert.doesNotMatch(mobileScreen, /createExtractionDraft\.mutate/);
  /*
   * The button that opens the editor says so. It used to say "edit the draft"
   * on a row where no draft existed yet, which is the one thing this test is
   * about: nothing is created before the merchant saves.
   */
  const reviewParts = read(
    "../components/products/ProductExtractionReviewParts.tsx",
  );
  assert.match(reviewParts, /استكمال البيانات في المحرّر/);
  assert.doesNotMatch(reviewParts, /مراجعة وتعديل المسودة/);
});

test("the catalog routes add/edit to the single product workspace instead of hosting an editor modal", () => {
  assert.doesNotMatch(mobileScreen, /useProductEditorWorkflow\(/);
  assert.doesNotMatch(mobileScreen, /visible=\{editor !== null\}/);
  assert.doesNotMatch(mobileScreen, /editProductId:\s*""/);
  assert.match(mobileScreen, /router\.push\("\/product\/new"\)/);
  assert.match(
    mobileScreen,
    /pathname: "\/product\/new", params: \{ seed: token \}/,
  );
  assert.match(mobileScreen, /pathname: "\/product\/\[id\]"/);
  // Both screens share one publish dialog workflow.
  assert.match(mobileScreen, /useProductPublishWorkflow\(/);
  assert.match(mobileScreen, /<ProductPublishDialog/);
  const detail = read("../components/products/ProductDetailScreen.tsx");
  assert.match(detail, /useProductEditorWorkflow\(/);
  assert.match(detail, /usePreventRemove\(/);
  assert.doesNotMatch(detail, /editProductId/);
});

test("publishing from product details opens the shared dialog in place without exiting to the catalog", () => {
  const detail = read("../components/products/ProductDetailScreen.tsx");
  const dialog = read("../components/products/ProductPublishDialog.tsx");
  const workflow = read("../hooks/use-product-publish-workflow.ts");
  const startPublish = /const startPublish = \(\) => \{([\s\S]*?)\n  \};/.exec(
    detail,
  );
  assert.ok(startPublish, "product detail has a startPublish handler");
  assert.match(startPublish[1], /publishWorkflow\.openReview\(\)/);
  assert.doesNotMatch(startPublish[1], /router\.|CATALOG_FALLBACK/);
  assert.doesNotMatch(detail, /publishProductId/);
  assert.doesNotMatch(mobileScreen, /publishProductId/);
  assert.match(
    detail,
    /<ProductPublishDialog\s+workflow=\{publishWorkflow\}\s+products=\{publishProducts\}/,
  );
  assert.match(
    mobileScreen,
    /<ProductPublishDialog\s+workflow=\{publishWorkflow\}\s+products=\{selectedProducts\}/,
  );
  assert.match(dialog, /<ProductPublishModal/);
  assert.match(dialog, /onClose=\{workflow\.closeReview\}/);
  assert.doesNotMatch(workflow, /router\./);
  // Caption writes and settled jobs refresh the open product's text and history,
  // not only the catalog list behind it.
  assert.match(workflow, /\["product-catalog", userKey\]/);
  assert.match(workflow, /\["catalog-product", userKey, workspaceId\]/);
  assert.match(
    workflow,
    /\["product-changes", userKey, workspaceId, productId\]/,
  );
});

test("review filter counts are hidden when the first load fails", () => {
  const tabs = read("../components/products/ProductCatalogTabs.tsx");
  assert.match(
    mobileScreen,
    /unavailable=\{\s*extractions\.data === undefined\s*&&\s*extractions\.isError\s*\}/,
  );
  /*
   * The dismissed badge is never invented: the server's counts exclude dismissed
   * rows, so the tab shows a number only after its own page has reported one.
   */
  assert.match(tabs, /const known = !dismissed \|\| dismissedCount !== null/);
  assert.match(tabs, /const count = dismissed \? \(dismissedCount \?\? 0\)/);
  assert.match(tabs, /!unavailable && known/);
});

test("review counts explain overlapping tabs and scoped dismissed results", () => {
  /*
   * The updates tab says what the rows are for, not how the counts are built:
   * the old line explained the taxonomy and left the merchant to guess whether
   * there was anything to do here.
   */
  assert.match(
    mobileScreen,
    /تعديلات مقترحة على منتجات معتمدة — اعتمدها أو ارفضها من البطاقة\./,
  );
  assert.match(mobileScreen, /الأعداد في التبويبات تشمل جميع المرسلين/);
  assert.match(mobileScreen, /النتائج المستبعدة/);
  assert.match(
    serverRoute,
    /suggestionCounts\.total - suggestionCounts\.superseded/,
  );
});

test("quota guidance promises a retry rather than an immediate resume", () => {
  assert.match(mobileQueueStrip, /سيُعاد فحصها تلقائيًا عند موعد المحاولة/);
  assert.doesNotMatch(mobileQueueStrip, /رقِّ خطتك لمتابعتها الآن/);
});

test("deep queues stop with an explanation rather than repeating a page", () => {
  assert.match(mobileScreen, /وصلت إلى حد عرض النتائج/);
  assert.match(
    serverRoute,
    /desc\(productExtractionSuggestions.createdAt\), desc\(productExtractionSuggestions.id\)/,
  );
});

/**
 * The queue is where a merchant lives for minutes at a time, and none of what
 * follows can be caught by a type: a ScrollView that keeps mounting every card,
 * a refresh control left on the wrong container, a preference written before it
 * was read. Each assertion below names one of those.
 */
test("the review list owns its scrolling, refreshing and place-keeping", () => {
  assert.match(mobileScreen, /<Page\s+scroll=\{false\}\s+bottomPadding=\{0\}/);
  /*
   * The bottom of the screen is a place for two things: a selection being acted
   * on, and walking the queue. Selection wins — it carries the destructive one.
   */
  assert.match(
    mobileScreen,
    /stickyFooter=\{selectionFooter \|\| reviewProgressFooter\}/,
  );
  // A queue of cards is not a dashboard: the reading column stays narrow.
  assert.match(
    mobileScreen,
    /contentMaxWidth=\{reviewScreen \? 880 : undefined\}/,
  );
  // Pull-to-refresh belongs to the list now; Page ignores it when scroll=false.
  assert.doesNotMatch(mobileScreen, /<Page[^>]*refreshControl/);
  assert.match(mobileScreen, /refreshControl=\{catalogRefreshControl\}/);
  /*
   * A decision deletes the open row. Native keeps the viewport still; web has no
   * such prop on its ScrollView and must not receive one.
   */
  assert.match(
    mobileScreen,
    /\.\.\.\(Platform\.OS === "web"\s*\?\s*\{\}\s*:\s*\{\s*maintainVisibleContentPosition/,
  );
});

test("the candidate-posts panel travels with the footer, not the header", () => {
  const footer = mobileScreen.indexOf("ListFooterComponent=");
  const panel = mobileScreen.indexOf("<ProductCandidatePostsPanel");
  const pageEnd = mobileScreen.indexOf("</Page>", footer);
  assert.ok(footer !== -1 && panel !== -1 && pageEnd !== -1);
  assert.ok(footer < panel, "the panel belongs to the list footer");
  assert.ok(panel < pageEnd, "the panel must stay inside the reviewed page");
});

test("the store price preference is read once, then written, never the reverse", () => {
  assert.match(
    mobileScreen,
    /const pricePreferencesHydrated = useRef\(false\)/,
  );
  assert.match(
    mobileScreen,
    /if \(!pricePreferencesHydrated\.current\) return;/,
  );
  assert.match(
    mobileScreen,
    /readPriceLabelPreferences\(\)\.then\(\(stored\) =>/,
  );
  assert.match(
    mobileScreen,
    /setPriceLabelPreference\(prev, activeWorkspaceId, label\)/,
  );
  // The card no longer decides which labels deserve the link with its own regex.
  assert.match(mobileReviewParts, /isPreferenceWorthyPriceLabel\(label\)/);
  assert.doesNotMatch(mobileReviewParts, /شمال\|جنوب\|قديم/);
  // And it no longer apologises for a preference that disappears on reload.
  assert.doesNotMatch(mobileReviewParts, /لهذا \$\{scope\} مؤقتًا/);
});

test("a collapsed card states its own next step, and an open one can be walked past", () => {
  // The triage verdict is a library call, not a second opinion written in JSX.
  assert.match(
    mobileReviewParts,
    /REVIEW_READINESS_BADGES\[reviewCardReadiness\(suggestion\)\]/,
  );
  // The words themselves live in the tested lib, not in the render.
  const priceLib = read("product-review-editor-price.ts");
  for (const label of ["جاهز للاعتماد", "يحتاج إجابة", "يحتاج المحرّر"]) {
    assert.ok(priceLib.includes(label), label);
  }
  assert.doesNotMatch(mobileReviewParts, /جاهز للاعتماد/);
  // Stepping is a request for the next card, not a decision on this one.
  assert.match(mobileScreen, /const stepReview = \(index: number\) => \{/);
  assert.match(mobileScreen, /stepReview\(expandedReviewIndex \+ 1\)/);
  assert.match(mobileScreen, /scrollToIndex\(\{/);
  // Variable row heights: an optimistic jump must be allowed to miss.
  assert.match(mobileScreen, /onScrollToIndexFailed=\{\(\) => undefined\}/);
});

test("a whole page can be selected for one bulk action, within a cap", () => {
  /*
   * Selecting 25 «ليست منتجًا» rows one checkbox at a time is why a queue stays
   * unread. The cap is real: the bulk path sends one request per row.
   */
  assert.match(mobileScreen, /const REVIEW_SELECTION_LIMIT = 25;/);
  assert.match(mobileScreen, /const toggleVisibleReviewSelection = \(\) => \{/);
  assert.match(
    mobileScreen,
    /reviewVisibleSuggestions\.map\(\(item\) => item\.id\),\s*allVisibleReviewSelected,\s*REVIEW_SELECTION_LIMIT,/,
  );
  assert.match(mobileScreen, /إلغاء تحديد الظاهر/);
  // «تحديد الظاهر · ٢٥»: no parentheses, which mirror badly in RTL text.
  assert.match(mobileScreen, /تحديد الظاهر · \$\{/);
});

test("the arrow keys walk the queue on web, and stop at the edges", () => {
  // A dialog owns the keyboard; a handler that used the key wins.
  assert.match(mobileScreen, /if \(event\.defaultPrevented\) return;/);
  assert.match(
    mobileScreen,
    /target\?\.closest\?\.\('\[role="dialog"\]'\)\) return;/,
  );
  assert.match(
    mobileScreen,
    /if \(Platform\.OS !== "web" \|\| !reviewScreen \|\| activeTab !== "extractions"\) \{/,
  );
  // Typing must never be intercepted, and no card has to be open to ignore a key.
  assert.match(
    mobileScreen,
    /tag === "input" \|\| tag === "textarea" \|\| target\?\.isContentEditable/,
  );
  assert.match(
    mobileScreen,
    /event\.key === "ArrowLeft" \? index \+ 1 : index - 1/,
  );
  assert.match(
    mobileScreen,
    /window\.removeEventListener\("keydown", handleKey\)/,
  );
});

test("the queue can be walked from the bottom of the screen", () => {
  assert.match(mobileScreen, /const reviewProgressFooter =/);
  assert.match(
    mobileScreen,
    /const reviewPositionLabel = \(index: number\) =>/,
  );
  // Never claim a 50-row queue while 285 wait on the server.
  assert.match(
    mobileScreen,
    /extractionPagination\.nextOffset !== null \? " محمّلة" : ""/,
  );
  // The card itself stays clean: no stepper between its title and the evidence.
  assert.doesNotMatch(mobileReviewParts, /positionLabel/);
});

test("the queue pages itself as it scrolls, without demanding a tap per page", () => {
  assert.match(mobileScreen, /onEndReached=\{loadMoreReviewPage\}/);
  // FlatList fires onEndReached on a list it has not measured yet.
  assert.match(
    mobileScreen,
    /if \(reviewListLoading \|\| reviewListData\.length === 0\) return;/,
  );
  assert.match(
    mobileScreen,
    /if \(extractions\.isFetchingNextPage \|\| !extractions\.hasNextPage\) return;/,
  );
  // The button stays: it is the fallback after a failed page.
  assert.match(mobileScreen, /تحميل المزيد من الاقتراحات/);
});
