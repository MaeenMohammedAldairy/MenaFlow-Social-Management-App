/**
 * Sections of the single product workspace.
 *
 * View mode and edit mode render these exact panels in this exact order:
 * readiness -> data & pricing -> post text -> inventory -> history. Only the
 * body of a field changes between reading and writing, so switching to edit
 * never moves the merchant to a different layout or a hidden stepper.
 */
import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import {
  ActionButton,
  AppSwitch,
  Panel,
  SectionTitle,
  StatusPill,
} from "@/components/Ui";
import {
  ChoiceField,
  DropdownField,
  Field,
} from "@/components/products/ProductFormFields";
import { productPublicationDisabledReason } from "@/components/products/ProductCatalogTabs";
import { useColors } from "@/hooks/useColors";
import type { CatalogProduct } from "@/lib/product-catalog-api";
import type { ProductDraft } from "@/hooks/use-product-editor-workflow";
import {
  formatArabicDateTime,
  formatArabicNumber,
  normalizeArabicDigits,
} from "@/lib/formatting";
import {
  PRODUCT_ALIAS_LIMIT,
  PRODUCT_ALIAS_MAX_LENGTH,
  PRODUCT_CURRENCIES,
  PRODUCT_INVENTORY_REASON_MAX_LENGTH,
  PRODUCT_STOCK_MAX,
  availableDraftStock,
  draftReadiness,
  effectiveDraftAvailability,
  isValidMoneyAmount,
  normalizeMoneyDraftInput,
  normalizeMoneyForSave,
  postTextMismatchNotice,
  type DraftFactField,
  type ProductAvailabilityValue,
  type ProductDraftChange,
  type ProductEditField,
  type ProductSaveAction,
  type ProductStatusValue,
} from "@/lib/product-editor";
import {
  beforeAfterText,
  detailNotes,
  type ChangeRow,
  type MovementRow,
  type PublicationRow,
} from "@/lib/product-detail";
import {
  marginLabel,
  marginMissingReason,
  productMargin,
} from "@/lib/product-margin";
import { productAvailabilityLabel } from "@/lib/product-comparison";
import { availableStock, isLowStock } from "@/lib/product-stock";
import { formatUserErrorMessage } from "@/lib/user-error-message";

export type FieldInputRef = React.ComponentRef<typeof CairoTextInput>;
export type FieldAnchorNode = React.ComponentRef<typeof View>;

export type FieldAnchors = {
  register: (field: ProductEditField, node: FieldAnchorNode | null) => void;
  input: (field: ProductEditField) => React.RefObject<FieldInputRef | null>;
};

function Anchor({
  field,
  anchors,
  children,
  style,
}: {
  field: ProductEditField;
  anchors: FieldAnchors;
  children: React.ReactNode;
  style?: object;
}) {
  return (
    <View
      collapsable={false}
      ref={(node) => anchors.register(field, node)}
      style={style}
    >
      {children}
    </View>
  );
}

export function InlineAction({
  label,
  icon,
  onPress,
  disabled = false,
}: {
  label: string;
  icon: LucideIconName;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.inlineActionButton,
        {
          opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
        },
      ]}
    >
      <View style={styles.inlineAction}>
        <Icon name={icon} size={15} color={colors.primary} />
        <Text style={[styles.inlineActionText, { color: colors.primary }]}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

function NoteLine({
  text,
  tone = "muted",
  icon,
}: {
  text: string;
  tone?: "muted" | "warning" | "error" | "primary";
  icon?: LucideIconName;
}) {
  const colors = useColors();
  const color =
    tone === "warning"
      ? colors.warning
      : tone === "error"
        ? colors.destructive
        : tone === "primary"
          ? colors.primary
          : colors.mutedForeground;
  return (
    <View style={styles.noteRow}>
      {icon ? <Icon name={icon} size={15} color={color} /> : null}
      <Text style={[styles.noteText, { color }]}>{text}</Text>
    </View>
  );
}

function formatDiffValue(value: string): string {
  return /^\d+(?:\.\d+)?$/.test(value)
    ? formatArabicNumber(Number(value))
    : value;
}

function diffFieldLabel(field: DraftFactField): string {
  switch (field) {
    case "name":
      return "الاسم";
    case "aliases":
      return "الأسماء البديلة";
    case "description":
      return "الوصف";
    case "price":
      return "السعر";
    case "currency":
      return "العملة";
    case "availability":
      return "التوفر";
    case "mediaUrls":
      return "الوسائط وترتيبها";
  }
}

function normalizedMoneyOrNull(
  value: string | null | undefined,
): string | null {
  if (!value?.trim()) return null;
  const normalized = normalizeMoneyForSave(value);
  return isValidMoneyAmount(normalized) ? normalized : null;
}

export function ProductReadinessPanel({
  product,
  draft,
  editing,
  mayWrite,
  busy,
  baseline,
  baselineReserved,
  stockReserved,
  verifiedAt,
  currentStatus,
  extractionDraft,
  sourceContext,
  importedFromPost,
  possibleDuplicate,
  overrideReason,
  issueField,
  editorError,
  changes,
  changedFacts,
  saveAction,
  anchors,
  onEditField,
  onOverrideReason,
  onPublish,
  onVerify,
  verifying = false,
}: {
  product: CatalogProduct | null;
  draft: ProductDraft;
  editing: boolean;
  mayWrite: boolean;
  busy: boolean;
  baseline: ProductDraft | null;
  baselineReserved: number;
  stockReserved: number;
  verifiedAt?: string | null;
  currentStatus?: ProductStatusValue;
  extractionDraft: boolean;
  sourceContext: readonly string[];
  importedFromPost: boolean;
  possibleDuplicate: boolean;
  overrideReason: string;
  issueField: ProductEditField | null;
  editorError: string;
  changes: readonly ProductDraftChange[];
  changedFacts: readonly DraftFactField[];
  saveAction: ProductSaveAction | null;
  anchors: FieldAnchors;
  onEditField: (field: ProductEditField | null) => void;
  onOverrideReason: (value: string) => void;
  onPublish: () => void;
  /** One-tap verification of the saved facts, offered in view mode. */
  onVerify?: () => void;
  verifying?: boolean;
}) {
  const colors = useColors();
  const [showAllDiff, setShowAllDiff] = useState(false);
  const live = draftReadiness(draft, {
    baseline,
    baselineReserved,
    stockReserved,
    verifiedAt,
    currentStatus,
    extractionDraft,
  });
  const gate = product ? productPublicationDisabledReason(product) : null;
  const notes = product ? detailNotes(product) : { advisory: [], review: [] };
  const isVerified = editing
    ? Boolean(verifiedAt)
    : Boolean(product?.verifiedAt);
  const verifiedDate = editing ? verifiedAt : product?.verifiedAt;
  const ready = editing ? live.publishable : !gate;
  const gateText = editing
    ? live.gate
    : (gate ?? "المنتج جاهز للنشر على الحسابات المرتبطة.");
  const blockers = editing ? live.blockers : [];
  // Only publication blockers make this "إكمال البيانات": a missing unit cost
  // is optional and already has its own "أضف تكلفة الوحدة" action above.
  const needsCompletion =
    blockers.length > 0 ||
    Boolean(!editing && product?.publicationBlockers.length);
  const visibleChanges = showAllDiff ? changes : changes.slice(0, 4);
  // A complete product whose only gate is verification: offer the action
  // itself instead of sending the merchant into edit mode to press save.
  const offerVerify = Boolean(
    !editing &&
    mayWrite &&
    onVerify &&
    product &&
    !product.verifiedAt &&
    product.status !== "archived" &&
    product.publicationBlockers.length === 0,
  );
  const verifyLabel =
    product?.status === "active" ? "اعتماد المنتج" : "تفعيل واعتماد المنتج";

  return (
    <Panel>
      <SectionTitle
        title="الجاهزية والاعتماد"
        action={
          <StatusPill
            label={ready ? "جاهز للنشر" : "غير جاهز للنشر"}
            tone={ready ? "green" : "amber"}
          />
        }
      />

      <Text
        accessibilityLiveRegion="polite"
        style={[
          styles.gate,
          { color: ready ? colors.primary : colors.warning },
        ]}
      >
        {offerVerify ? "البيانات مكتملة وتنتظر اعتمادك قبل النشر." : gateText}
      </Text>

      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        {isVerified
          ? `معتمد للنشر والرد الآلي${formatArabicDateTime(verifiedDate) ? ` · ${formatArabicDateTime(verifiedDate)}` : ""}`
          : offerVerify
            ? `راجع الاسم والسعر والتوفر والوصف أعلاه ثم اضغط «${verifyLabel}». النشر والرد الآلي يستخدمان المنتجات المعتمدة فقط.`
            : "لم يُعتمد بعد. النشر والرد الآلي يستخدمان المنتجات المعتمدة فقط، والاعتماد يتم بمراجعة بشرية."}
      </Text>

      {editing && blockers.length ? (
        <View style={styles.blockerList}>
          {blockers.map((blocker) => (
            <Pressable
              key={blocker.field}
              accessibilityRole="button"
              accessibilityLabel={`الانتقال إلى ${blocker.label}`}
              onPress={() => onEditField(blocker.field)}
              style={({ pressed }) => [
                styles.blockerChip,
                {
                  backgroundColor: colors.warningSoft,
                  borderColor: colors.controlBorder,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text style={[styles.blockerText, { color: colors.warning }]}>
                ينقصه: {blocker.label}
              </Text>
              <Icon name="chevron-left" size={14} color={colors.warning} />
            </Pressable>
          ))}
        </View>
      ) : null}

      {editing && live.advisory.length ? (
        <NoteLine
          text={`يمكن تحسينه دون أن يمنع الحفظ: ${live.advisory.join(" · ")}`}
          icon="info"
        />
      ) : null}
      {!editing && notes.advisory.length ? (
        <NoteLine
          text={`يمكن تحسينه: ${notes.advisory.join(" · ")}`}
          icon="info"
        />
      ) : null}
      {notes.review.map((message) => (
        <NoteLine
          key={message}
          text={message}
          tone="warning"
          icon="alert-circle"
        />
      ))}

      {sourceContext.length || importedFromPost ? (
        <View
          style={[
            styles.sourceBox,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <NoteLine
            icon="link-2"
            tone="primary"
            text={
              importedFromPost
                ? "سيُربط هذا المنتج بالمنشور المستورد عند أول حفظ ناجح."
                : "بيانات مبدئية من مصدر مرتبط — راجعها قبل الاعتماد."
            }
          />
          {sourceContext.map((line) => (
            <Text
              key={line}
              style={[styles.helper, { color: colors.foreground }]}
            >
              {line}
            </Text>
          ))}
        </View>
      ) : null}

      {editing && possibleDuplicate ? (
        <Anchor field="overrideReason" anchors={anchors}>
          <Field
            label="سبب إنشاء منتج منفصل عن المطابق"
            value={overrideReason}
            onChangeText={onOverrideReason}
            required
            multiline
            maxLength={240}
            disabled={busy}
            placeholder="مثلاً: لون أو مقاس مختلف عن المنتج المطابق"
            inputRef={anchors.input("overrideReason")}
            error={issueField === "overrideReason" ? editorError : null}
            hint="رصد النظام منتجًا مشابهًا؛ وضّح الفرق لإنشاء سجل مستقل."
          />
        </Anchor>
      ) : null}

      {editing && changes.length ? (
        <View
          style={[
            styles.diffBox,
            {
              backgroundColor: colors.secondary,
              borderColor: changedFacts.length ? colors.warning : colors.border,
            },
          ]}
        >
          <Text style={[styles.subheading, { color: colors.foreground }]}>
            ملخص التغييرات ({formatArabicNumber(changes.length)})
          </Text>
          {changedFacts.length > 0 && isVerified ? (
            <NoteLine
              tone="warning"
              icon="shield"
              text={`تغيّرت حقائق معتمدة: ${changedFacts.map(diffFieldLabel).join("، ")}. ${saveAction?.resealsVerification ? "الحفظ الآن سيعيد اعتمادها للرد الآلي." : ""}`}
            />
          ) : changedFacts.length > 0 ? (
            <NoteLine
              tone="primary"
              icon="info"
              text={`الحقائق التي يعتمد عليها الرد الآلي والمتغيّرة: ${changedFacts.map(diffFieldLabel).join("، ")}.`}
            />
          ) : (
            <NoteLine
              tone="primary"
              icon="check-circle"
              text="لا تغيّر هذه التعديلات حقائق الرد الآلي؛ تُحفظ كتعديل عادي دون إعادة ختم الاعتماد."
            />
          )}
          {visibleChanges.map((change) => (
            <View key={change.key} style={styles.diffRow}>
              <Text style={[styles.diffLabel, { color: colors.foreground }]}>
                {change.label}
                {change.fact ? " *" : ""}
              </Text>
              <Text
                style={[styles.diffValues, { color: colors.mutedForeground }]}
              >
                {beforeAfterText(
                  formatDiffValue(change.before),
                  formatDiffValue(change.after),
                )}
              </Text>
            </View>
          ))}
          {changes.length > 4 ? (
            <InlineAction
              label={
                showAllDiff
                  ? "إخفاء بقية الفروقات"
                  : `عرض كل الفروقات (${formatArabicNumber(changes.length)})`
              }
              icon={showAllDiff ? "chevron-up" : "chevron-down"}
              onPress={() => setShowAllDiff((value) => !value)}
            />
          ) : null}
          <Text style={[styles.micro, { color: colors.mutedForeground }]}>
            {baseline
              ? "* حقائق يستخدمها الرد الآلي والنشر."
              : "هذه أول نسخة من السجل؛ ستظهر مقارنات قبل/بعد بعد أول حفظ."}
          </Text>
        </View>
      ) : null}

      {offerVerify ? (
        <View style={styles.actionRow}>
          <ActionButton
            label={verifying ? "جارٍ الاعتماد…" : verifyLabel}
            icon="shield"
            disabled={busy || verifying}
            onPress={() => onVerify?.()}
          />
          <ActionButton
            label="تعديل"
            icon="edit-3"
            secondary
            disabled={verifying}
            onPress={() => onEditField(null)}
          />
        </View>
      ) : !editing && mayWrite && product ? (
        <View style={styles.actionRow}>
          <ActionButton
            label={needsCompletion ? "إكمال البيانات" : "تعديل المنتج"}
            icon="edit-3"
            onPress={() =>
              onEditField(
                (product.publicationBlockers[0] as
                  ProductEditField | undefined) ?? null,
              )
            }
          />
          <ActionButton
            label="نشر"
            icon="send"
            secondary
            disabled={Boolean(gate)}
            onPress={onPublish}
          />
        </View>
      ) : null}
      {!editing && !mayWrite ? (
        <NoteLine
          icon="eye"
          text="وضع القراءة فقط: يمكنك نسخ نص المنشور ومشاركته، بينما التعديل والاعتماد والنشر لمالك مساحة العمل والمشرفين."
        />
      ) : null}
    </Panel>
  );
}

export function ProductFactsPanel({
  product,
  draft,
  editing,
  busy,
  issueField,
  editorError,
  extractionDraft,
  stockReserved = 0,
  anchors,
  onUpdate,
  onEditField,
}: {
  product: CatalogProduct | null;
  draft: ProductDraft;
  editing: boolean;
  busy: boolean;
  issueField: ProductEditField | null;
  editorError: string;
  extractionDraft: boolean;
  /** Units held by open orders; the server derives availability net of them. */
  stockReserved?: number;
  anchors: FieldAnchors;
  onUpdate: (changes: Partial<ProductDraft>) => void;
  onEditField: (field: ProductEditField) => void;
}) {
  const colors = useColors();
  const [aliasesFocused, setAliasesFocused] = useState(false);
  const joinedAliases = draft.aliases.join("، ");
  const [aliasesText, setAliasesText] = useState(joinedAliases);
  useEffect(() => {
    if (!aliasesFocused) setAliasesText(joinedAliases);
  }, [joinedAliases, aliasesFocused]);

  const priceForCalc = normalizedMoneyOrNull(draft.price);
  const costForCalc = normalizedMoneyOrNull(draft.costPrice);
  const liveMargin = productMargin({
    price: priceForCalc,
    costPrice: costForCalc,
    currency: draft.currency,
  });
  const liveMarginLabel = marginLabel(liveMargin);
  const hasPrice = Boolean(draft.price?.trim());
  const currencyOptions =
    draft.currency &&
    !PRODUCT_CURRENCIES.some((option) => option.value === draft.currency)
      ? [
          { value: draft.currency, label: draft.currency },
          ...PRODUCT_CURRENCIES,
        ]
      : [...PRODUCT_CURRENCIES];
  const derivedAvailability = effectiveDraftAvailability(draft, stockReserved);
  const fieldError = (field: ProductEditField) =>
    issueField === field && editorError ? editorError : null;
  const savedMarginLoss = (product?.marginPercent ?? 0) < 0;

  if (!editing && product) {
    return (
      <Panel>
        {/* The product's identity leads the page: name, then price. */}
        <Text
          accessibilityRole="header"
          style={[styles.productTitle, { color: colors.foreground }]}
        >
          {product.name.trim() || "منتج بدون اسم"}
        </Text>
        <View style={styles.priceLine}>
          <Text style={[styles.price, { color: colors.foreground }]}>
            {product.priceLabel ?? "السعر غير محدد"}
          </Text>
          {product.marginLabel ? (
            <Text
              style={[
                styles.marginChip,
                {
                  color: savedMarginLoss
                    ? colors.destructive
                    : colors.accentForeground,
                  backgroundColor: savedMarginLoss
                    ? colors.destructiveSoft
                    : colors.accent,
                },
              ]}
            >
              {product.marginLabel}
            </Text>
          ) : null}
        </View>
        <View style={styles.pillRow}>
          <StatusPill
            label={productAvailabilityLabel(
              product.availability,
              "التوفر غير محدد",
            )}
            tone="blue"
          />
          {product.costPrice ? (
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              تكلفة الوحدة مسجّلة
            </Text>
          ) : (
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              {product.price
                ? "لم تُسجّل تكلفة الوحدة بعد"
                : "أضف السعر أولًا ثم تكلفة الوحدة لمعرفة الهامش"}
            </Text>
          )}
        </View>
        {product.price && !product.costPrice ? (
          <InlineAction
            label="أضف تكلفة الوحدة لمعرفة هامش الربح"
            icon="edit-3"
            onPress={() => onEditField("costPrice")}
          />
        ) : null}
        {product.priceNorth ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            سعر الشمال:{" "}
            <Text style={{ color: colors.foreground }}>
              {"\u2068"}
              {`${product.priceNorth} ${product.currencyNorth ?? ""}`.trim()}
              {"\u2069"}
            </Text>
          </Text>
        ) : null}
        {product.priceSouth ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            سعر الجنوب:{" "}
            <Text style={{ color: colors.foreground }}>
              {"\u2068"}
              {`${product.priceSouth} ${product.currencySouth ?? ""}`.trim()}
              {"\u2069"}
            </Text>
          </Text>
        ) : null}
        {product.description.trim() ? (
          <Text style={[styles.body, { color: colors.foreground }]}>
            {product.description.trim()}
          </Text>
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            لا يوجد وصف بعد. الوصف يظهر في المنشور ويشرح المنتج للزبون.
          </Text>
        )}
        {/*
          One line per fact: a long generated SKU (MF-00325431FA7C0B1B) used to
          wrap the aliases mid-phrase onto a second line.
        */}
        <View style={styles.factList}>
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            رقم المنتج / SKU:{" "}
            <Text style={{ color: colors.foreground }}>
              {product.sku ? `\u2068${product.sku}\u2069` : "—"}
            </Text>
          </Text>
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            الأسماء البديلة:{" "}
            <Text style={{ color: colors.foreground }}>
              {product.aliases.length ? product.aliases.join("، ") : "—"}
            </Text>
          </Text>
        </View>
      </Panel>
    );
  }

  return (
    <Panel>
      <SectionTitle title="البيانات والتسعير" />

      <Anchor field="name" anchors={anchors}>
        <Field
          label="اسم المنتج"
          value={draft.name}
          onChangeText={(name) => onUpdate({ name })}
          required
          maxLength={200}
          disabled={busy}
          placeholder="مثلاً: حقيبة يد جلد طبيعي"
          inputRef={anchors.input("name")}
          error={fieldError("name")}
        />
      </Anchor>

      <View style={styles.moneyRow}>
        <View style={styles.moneyPrice}>
          <Anchor field="price" anchors={anchors}>
            <Field
              label="سعر البيع"
              value={draft.price ?? ""}
              onChangeText={(value) =>
                onUpdate({ price: normalizeMoneyDraftInput(value) })
              }
              onBlur={() => {
                if (!draft.price?.trim()) onUpdate({ price: null });
              }}
              required
              keyboardType="decimal-pad"
              writingDirection="ltr"
              maxLength={16}
              disabled={busy}
              placeholder="12500"
              inputRef={anchors.input("price")}
              error={fieldError("price")}
            />
          </Anchor>
        </View>
        <View style={styles.moneyCurrency}>
          <Anchor field="currency" anchors={anchors}>
            <DropdownField
              label="العملة"
              options={currencyOptions}
              value={draft.currency ?? ""}
              onSelect={(currency) => onUpdate({ currency: currency || null })}
              disabled={busy}
              error={fieldError("currency")}
              hint={
                hasPrice && !draft.currency ? "مطلوبة عند إدخال سعر" : undefined
              }
            />
          </Anchor>
        </View>
      </View>

      <Anchor field="costPrice" anchors={anchors}>
        <Field
          label="تكلفة الوحدة (اختياري، داخلي)"
          value={draft.costPrice ?? ""}
          onChangeText={(value) =>
            onUpdate({ costPrice: normalizeMoneyDraftInput(value) })
          }
          onBlur={() => {
            if (!draft.costPrice?.trim()) onUpdate({ costPrice: null });
          }}
          keyboardType="decimal-pad"
          writingDirection="ltr"
          maxLength={16}
          disabled={busy || (!hasPrice && !draft.costPrice)}
          placeholder={hasPrice ? "8000" : "أدخل السعر أولًا"}
          inputRef={anchors.input("costPrice")}
          error={fieldError("costPrice")}
          hint={
            !hasPrice
              ? "أدخل السعر أولًا لتفعيل تكلفة الوحدة؛ مسح السعر يمسح التكلفة معه."
              : "لا تظهر للزبون؛ تُستخدم لحساب الربح والهامش فقط."
          }
        />
      </Anchor>

      {/* Native regional prices (strict plan Phase 5): الشمال والجنوب أسعار
          أصيلة للمنتج، كلٌّ بعملته، ولا تحل محل سعر البيع الرئيسي. */}
      <View style={styles.moneyRow}>
        <View style={styles.moneyPrice}>
          <Anchor field="priceNorth" anchors={anchors}>
            <Field
              label="سعر الشمال (اختياري)"
              value={draft.priceNorth ?? ""}
              onChangeText={(value) =>
                onUpdate({ priceNorth: normalizeMoneyDraftInput(value) })
              }
              onBlur={() => {
                if (!draft.priceNorth?.trim()) onUpdate({ priceNorth: null });
              }}
              keyboardType="decimal-pad"
              writingDirection="ltr"
              maxLength={16}
              disabled={busy}
              placeholder="12500"
              inputRef={anchors.input("priceNorth")}
              error={fieldError("priceNorth")}
            />
          </Anchor>
        </View>
        <View style={styles.moneyCurrency}>
          <Anchor field="currencyNorth" anchors={anchors}>
            <DropdownField
              label="عملة الشمال"
              options={currencyOptions}
              value={draft.currencyNorth ?? ""}
              onSelect={(currency) =>
                onUpdate({ currencyNorth: currency || null })
              }
              disabled={busy}
              error={fieldError("currencyNorth")}
              hint={
                draft.priceNorth?.trim() && !draft.currencyNorth
                  ? "مطلوبة عند إدخال سعر الشمال"
                  : undefined
              }
            />
          </Anchor>
        </View>
      </View>

      <View style={styles.moneyRow}>
        <View style={styles.moneyPrice}>
          <Anchor field="priceSouth" anchors={anchors}>
            <Field
              label="سعر الجنوب (اختياري)"
              value={draft.priceSouth ?? ""}
              onChangeText={(value) =>
                onUpdate({ priceSouth: normalizeMoneyDraftInput(value) })
              }
              onBlur={() => {
                if (!draft.priceSouth?.trim()) onUpdate({ priceSouth: null });
              }}
              keyboardType="decimal-pad"
              writingDirection="ltr"
              maxLength={16}
              disabled={busy}
              placeholder="60"
              inputRef={anchors.input("priceSouth")}
              error={fieldError("priceSouth")}
            />
          </Anchor>
        </View>
        <View style={styles.moneyCurrency}>
          <Anchor field="currencySouth" anchors={anchors}>
            <DropdownField
              label="عملة الجنوب"
              options={currencyOptions}
              value={draft.currencySouth ?? ""}
              onSelect={(currency) =>
                onUpdate({ currencySouth: currency || null })
              }
              disabled={busy}
              error={fieldError("currencySouth")}
              hint={
                draft.priceSouth?.trim() && !draft.currencySouth
                  ? "مطلوبة عند إدخال سعر الجنوب"
                  : undefined
              }
            />
          </Anchor>
        </View>
      </View>

      <View
        style={[
          styles.marginBox,
          {
            backgroundColor:
              liveMargin.kind === "known" && liveMargin.loss
                ? colors.destructiveSoft
                : colors.secondary,
            borderColor: colors.border,
          },
        ]}
      >
        <Text
          accessibilityLiveRegion="polite"
          style={[
            styles.marginTitle,
            {
              color:
                liveMargin.kind === "known" && liveMargin.loss
                  ? colors.destructive
                  : colors.foreground,
            },
          ]}
        >
          {liveMargin.kind === "known"
            ? `${liveMarginLabel} · ربح الوحدة: ${liveMargin.profitLabel}`
            : "هامش الربح غير محسوب بعد"}
        </Text>
        <Text style={[styles.micro, { color: colors.mutedForeground }]}>
          {liveMargin.kind === "known"
            ? liveMargin.loss
              ? "سعر البيع أقل من التكلفة؛ راجع السعر أو التكلفة قبل النشر."
              : "يُحدَّث مباشرة أثناء الكتابة قبل الحفظ."
            : marginMissingReason(liveMargin)}
        </Text>
      </View>

      <Anchor field="availability" anchors={anchors}>
        {draft.inventoryTracked ? (
          <View style={styles.readonlyField}>
            <Text style={[styles.fieldTitle, { color: colors.foreground }]}>
              حالة التوفر (محسوبة من المخزون)
            </Text>
            <View style={styles.pillRow}>
              <StatusPill
                label={productAvailabilityLabel(derivedAvailability)}
                tone={derivedAvailability === "in_stock" ? "green" : "amber"}
              />
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                المتاح بعد الحجز:{" "}
                {formatArabicNumber(availableDraftStock(draft, stockReserved))}
              </Text>
            </View>
            <NoteLine text="تتبع المخزون مفعّل؛ يُشتق التوفر تلقائيًا من الكمية الفعلية ناقص المحجوز للطلبات." />
          </View>
        ) : (
          <ChoiceField
            label="حالة التوفر"
            value={draft.availability}
            disabled={busy}
            onSelect={(value) =>
              onUpdate({
                availability: value as ProductAvailabilityValue,
              })
            }
            options={[
              { value: "unknown", label: "غير محدد" },
              { value: "in_stock", label: "متوفر" },
              { value: "out_of_stock", label: "غير متوفر" },
              { value: "preorder", label: "طلب مسبق" },
            ]}
            error={fieldError("availability")}
            hint={
              draft.availability === "unknown"
                ? "حدّد حالة التوفر ليصبح المنتج جاهزًا للنشر."
                : undefined
            }
          />
        )}
      </Anchor>

      <Anchor field="status" anchors={anchors}>
        <ChoiceField
          label="حالة السجل"
          value={extractionDraft ? "draft" : draft.status}
          disabled={busy || extractionDraft}
          onSelect={(value) =>
            onUpdate({ status: value as ProductStatusValue })
          }
          options={[
            { value: "draft", label: "مسودة" },
            { value: "active", label: "معتمد للرد الآلي" },
            { value: "archived", label: "مؤرشف" },
          ]}
          hint={
            extractionDraft
              ? "مسودات الاستخراج تُحفظ غير معتمدة أولًا؛ يمكنك تفعيلها بعد الحفظ من نفس الشاشة."
              : draft.status === "active"
                ? "اختيار «معتمد» مع الحفظ يُعد مراجعة بشرية لحقائق المنتج عند تغيّرها أو عند أول اعتماد."
                : draft.status === "archived"
                  ? "المؤرشف لا يُنشر ولا يُستخدم للرد الآلي حتى يُعاد تفعيله."
                  : "المسودة محفوظة في الكتالوج دون اعتماد للرد الآلي."
          }
        />
      </Anchor>

      <Anchor field="description" anchors={anchors}>
        <Field
          label="وصف المنتج"
          value={draft.description}
          onChangeText={(description) => onUpdate({ description })}
          multiline
          maxLength={3000}
          disabled={busy}
          placeholder="الخامة، المقاسات، الألوان، وما يميز المنتج…"
          inputRef={anchors.input("description")}
          error={fieldError("description")}
          hint={`${formatArabicNumber(draft.description.length)} / ${formatArabicNumber(3000)} حرف`}
        />
      </Anchor>

      <Anchor field="sku" anchors={anchors}>
        <Field
          label="رقم المنتج / SKU (اختياري)"
          value={draft.sku ?? ""}
          onChangeText={(value) => onUpdate({ sku: value })}
          onBlur={() => onUpdate({ sku: draft.sku?.trim() || null })}
          autoCapitalize="characters"
          writingDirection="ltr"
          maxLength={100}
          disabled={busy}
          placeholder="BAG-BRN-01"
          inputRef={anchors.input("sku")}
          error={fieldError("sku")}
        />
      </Anchor>

      <Anchor field="aliases" anchors={anchors}>
        <Field
          label="الأسماء البديلة (تفصل بينها بفاصلة)"
          value={aliasesFocused ? aliasesText : joinedAliases}
          onChangeText={(text) => {
            setAliasesText(text);
            onUpdate({
              aliases: text
                .split(/[,،\n]/)
                .map((alias) => alias.trim())
                .filter(Boolean),
            });
          }}
          onBlur={() => {
            setAliasesFocused(false);
            setAliasesText(draft.aliases.join("، "));
          }}
          multiline
          maxLength={PRODUCT_ALIAS_LIMIT * (PRODUCT_ALIAS_MAX_LENGTH + 2)}
          disabled={busy}
          placeholder="شنطة يد، حقيبة نسائية، بق جلد"
          inputRef={anchors.input("aliases")}
          error={fieldError("aliases")}
          onFocus={() => {
            setAliasesText(joinedAliases);
            setAliasesFocused(true);
          }}
          hint={`تساعد الرد الآلي على التعرف على المنتج · ${formatArabicNumber(draft.aliases.length)} / ${formatArabicNumber(PRODUCT_ALIAS_LIMIT)} اسمًا (حتى ${formatArabicNumber(PRODUCT_ALIAS_MAX_LENGTH)} حرفًا للاسم)`}
        />
      </Anchor>
    </Panel>
  );
}

export function ProductPostTextPanel({
  product,
  changes,
  onCopy,
}: {
  product: CatalogProduct | null;
  changes: readonly ProductDraftChange[];
  onCopy: () => void;
}) {
  const colors = useColors();
  const mismatch = product
    ? postTextMismatchNotice({
        changes,
        postTextSource: product.postTextSource,
        publicationText: product.publicationText,
      })
    : null;

  return (
    <Panel>
      <SectionTitle
        title="نص المنشور"
        action={
          product ? (
            <InlineAction label="نسخ أو مشاركة" icon="copy" onPress={onCopy} />
          ) : null
        }
      />
      {mismatch ? (
        <View
          accessibilityRole="alert"
          style={[
            styles.mismatchBox,
            {
              backgroundColor: colors.warningSoft,
              borderColor: colors.warning,
            },
          ]}
        >
          <NoteLine tone="warning" icon="alert-circle" text={mismatch} />
        </View>
      ) : null}
      {product ? (
        <>
          <Text
            selectable
            style={[
              styles.publicationText,
              { color: colors.foreground, backgroundColor: colors.secondary },
            ]}
          >
            {product.publicationText}
          </Text>
          {product.postTextSource === "ai" ? (
            <NoteLine
              text={`نص ولّده الذكاء الاصطناعي واعتمدته${product.postTextUpdatedAt ? ` · ${formatArabicDateTime(product.postTextUpdatedAt)}` : ""} · لا يتغيّر تلقائيًا بحفظ المنتج.`}
            />
          ) : product.postTextSource === "manual" ? (
            <NoteLine
              text={`نص كتبته أنت${product.postTextUpdatedAt ? ` · ${formatArabicDateTime(product.postTextUpdatedAt)}` : ""} · لا يتغيّر تلقائيًا بحفظ المنتج.`}
            />
          ) : (
            <NoteLine text="نص مولّد تلقائيًا من بيانات المنتج المحفوظة؛ يتحدّث بعد الحفظ. يمكنك تخصيصه من نافذة النشر." />
          )}
        </>
      ) : (
        <NoteLine
          icon="info"
          text="بعد إنشاء المنتج سيظهر هنا نص المنشور المولّد من بياناته، ويمكنك نسخه أو تخصيصه من نافذة النشر."
        />
      )}
    </Panel>
  );
}

function StockStat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number;
  tone?: "default" | "warning";
}) {
  const colors = useColors();
  return (
    <View style={styles.stat}>
      <Text
        style={[
          styles.statValue,
          { color: tone === "warning" ? colors.warning : colors.foreground },
        ]}
      >
        {formatArabicNumber(value)}
      </Text>
      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        {label}
      </Text>
    </View>
  );
}

export function ProductMovementsList({
  movements,
  isPending,
  isError,
  error,
}: {
  movements: readonly MovementRow[];
  isPending: boolean;
  isError: boolean;
  error: unknown;
}) {
  const colors = useColors();
  if (movements.length) {
    return (
      <>
        <Text style={[styles.subheading, { color: colors.foreground }]}>
          آخر الحركات
        </Text>
        {movements.slice(0, 10).map((movement) => (
          <View
            key={movement.id}
            style={[styles.row, { borderTopColor: colors.border }]}
          >
            <View style={styles.rowCopy}>
              <Text style={[styles.rowTitle, { color: colors.foreground }]}>
                {movement.label}
              </Text>
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                {formatArabicDateTime(movement.at) ?? movement.at}
                {movement.reason.trim() ? ` · ${movement.reason}` : ""}
              </Text>
            </View>
            <Text
              style={[
                styles.rowValue,
                {
                  color:
                    movement.direction === "in"
                      ? colors.primary
                      : movement.direction === "out"
                        ? colors.warning
                        : colors.mutedForeground,
                },
              ]}
            >
              {movement.deltaLabel}
            </Text>
          </View>
        ))}
      </>
    );
  }
  if (isPending) {
    return (
      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        جارٍ تحميل حركات المخزون…
      </Text>
    );
  }
  if (isError) {
    return (
      <Text style={[styles.helper, { color: colors.warning }]}>
        {formatUserErrorMessage(error, "تعذّر تحميل حركات المخزون.")}
      </Text>
    );
  }
  return (
    <Text style={[styles.helper, { color: colors.mutedForeground }]}>
      لا توجد حركات مخزون مسجلة بعد.
    </Text>
  );
}

function integerDraftText(value: string, fallback: number): number {
  const digits = normalizeArabicDigits(value).replace(/[^0-9]/g, "");
  if (!digits) return 0;
  const parsed = Number(digits);
  return Number.isFinite(parsed)
    ? Math.min(PRODUCT_STOCK_MAX, parsed)
    : fallback;
}

export function ProductInventoryPanel({
  product,
  draft,
  baseline,
  editing,
  busy,
  stockReserved,
  issueField,
  editorError,
  movements,
  movementsPending,
  movementsError,
  movementsErrorValue,
  anchors,
  onUpdate,
}: {
  product: CatalogProduct | null;
  draft: ProductDraft;
  baseline: ProductDraft | null;
  editing: boolean;
  busy: boolean;
  stockReserved: number;
  issueField: ProductEditField | null;
  editorError: string;
  movements: readonly MovementRow[];
  movementsPending: boolean;
  movementsError: boolean;
  movementsErrorValue: unknown;
  anchors: FieldAnchors;
  onUpdate: (changes: Partial<ProductDraft>) => void;
}) {
  const colors = useColors();
  const [stockFocused, setStockFocused] = useState(false);
  const [thresholdFocused, setThresholdFocused] = useState(false);
  const [stockText, setStockText] = useState(String(draft.stockOnHand ?? 0));
  const [thresholdText, setThresholdText] = useState(
    String(draft.lowStockThreshold ?? 0),
  );
  const externalStock = String(draft.stockOnHand ?? 0);
  const externalThreshold = String(draft.lowStockThreshold ?? 0);
  useEffect(() => {
    if (!stockFocused) setStockText(externalStock);
  }, [externalStock, stockFocused]);
  useEffect(() => {
    if (!thresholdFocused) setThresholdText(externalThreshold);
  }, [externalThreshold, thresholdFocused]);

  if (!editing) {
    if (!product?.inventoryTracked) {
      return (
        <Panel>
          <SectionTitle title="المخزون" />
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            {product
              ? "المخزون غير متتبَّع لهذا المنتج. فعّل التتبع من وضع التعديل إن كنت تبيع بكميات محدودة."
              : "يمكنك تفعيل تتبع الكمية أثناء إنشاء المنتج إن كنت تبيع بكميات محدودة."}
          </Text>
        </Panel>
      );
    }
    const available = availableStock(product);
    const lowStock = isLowStock(product, available);
    return (
      <Panel>
        <SectionTitle title="المخزون" />
        <View style={styles.statRow}>
          <StockStat label="في المخزون" value={product.stockOnHand} />
          <StockStat label="محجوز للطلبات" value={product.stockReserved} />
          <StockStat
            label="متاح للبيع"
            value={available}
            tone={lowStock ? "warning" : "default"}
          />
        </View>
        {lowStock ? (
          <NoteLine
            tone="warning"
            icon="alert-circle"
            text={`المخزون المتاح عند حد التنبيه أو دونه${product.lowStockThreshold > 0 ? ` (${formatArabicNumber(product.lowStockThreshold)})` : ""}.`}
          />
        ) : null}
        <ProductMovementsList
          movements={movements}
          isPending={movementsPending}
          isError={movementsError}
          error={movementsErrorValue}
        />
      </Panel>
    );
  }

  const reserved = Math.max(0, stockReserved);
  const tracked = Boolean(draft.inventoryTracked);
  const onHand = draft.stockOnHand ?? 0;
  const threshold = draft.lowStockThreshold ?? 0;
  const available = availableDraftStock(draft, reserved);
  const lowStock = tracked && threshold > 0 && available <= threshold;
  const belowReserved = tracked && onHand < reserved;
  const initialStock = baseline?.inventoryTracked
    ? (baseline.stockOnHand ?? 0)
    : null;
  const quantityChanged =
    tracked && (initialStock === null ? onHand > 0 : initialStock !== onHand);
  const fieldError = (field: ProductEditField) =>
    issueField === field && editorError ? editorError : null;

  return (
    <Panel>
      <SectionTitle title="المخزون" />
      <Anchor field="inventoryTracked" anchors={anchors}>
        <View
          style={[
            styles.switchRow,
            {
              borderColor: fieldError("inventoryTracked")
                ? colors.destructive
                : colors.border,
            },
          ]}
        >
          <View style={styles.switchCopy}>
            <Text style={[styles.fieldTitle, { color: colors.foreground }]}>
              تتبّع كمية المخزون
            </Text>
            <Text style={[styles.micro, { color: colors.mutedForeground }]}>
              عند التفعيل يُحسب التوفر تلقائيًا وتُحجز الكميات للطلبات.
            </Text>
          </View>
          <AppSwitch
            value={tracked}
            disabled={busy}
            accessibilityLabel="تتبّع كمية المخزون"
            accessibilityHint={
              reserved > 0
                ? `على المنتج ${reserved} محجوزة؛ لا يمكن إيقاف التتبع قبل انتهاء الحجز`
                : undefined
            }
            onValueChange={(next) => {
              if (!next) {
                onUpdate({ inventoryTracked: false, inventoryReason: "" });
                return;
              }
              onUpdate({
                inventoryTracked: true,
                availability:
                  (draft.stockOnHand ?? 0) > reserved
                    ? "in_stock"
                    : "out_of_stock",
              });
            }}
          />
        </View>
        {fieldError("inventoryTracked") ? (
          <Text
            accessibilityRole="alert"
            style={[styles.errorText, { color: colors.destructive }]}
          >
            {fieldError("inventoryTracked")}
          </Text>
        ) : null}
      </Anchor>

      {tracked ? (
        <>
          <View style={styles.statRow}>
            <StockStat label="الفعلية" value={onHand} />
            <StockStat label="محجوز للطلبات" value={reserved} />
            <StockStat
              label="متاح للبيع"
              value={available}
              tone={lowStock || belowReserved ? "warning" : "default"}
            />
          </View>
          {reserved > 0 ? (
            <NoteLine
              tone="primary"
              icon="shield"
              text={`لا يمكن أن تقل الكمية الفعلية عن ${formatArabicNumber(reserved)} محجوزة للطلبات، ولا يمكن إيقاف التتبع قبل تحريرها.`}
            />
          ) : null}
          {lowStock && !belowReserved ? (
            <NoteLine
              tone="warning"
              icon="alert-circle"
              text={`المتاح الآن عند حد التنبيه (${formatArabicNumber(threshold)}) أو دونه.`}
            />
          ) : null}

          <View style={styles.moneyRow}>
            <View style={styles.moneyHalf}>
              <Anchor field="stockOnHand" anchors={anchors}>
                <Field
                  label={
                    initialStock === null
                      ? "الرصيد الافتتاحي"
                      : "الكمية الفعلية"
                  }
                  value={stockFocused ? stockText : externalStock}
                  onChangeText={(text) => {
                    const digits = normalizeArabicDigits(text)
                      .replace(/[^0-9]/g, "")
                      .slice(0, 10);
                    setStockText(digits);
                    onUpdate({
                      stockOnHand: integerDraftText(digits, onHand),
                    });
                  }}
                  keyboardType="number-pad"
                  writingDirection="ltr"
                  maxLength={10}
                  disabled={busy}
                  inputRef={anchors.input("stockOnHand")}
                  error={fieldError("stockOnHand")}
                  hint={
                    reserved > 0
                      ? `الحد الأدنى المقبول: ${formatArabicNumber(reserved)}`
                      : undefined
                  }
                  onFocus={() => {
                    setStockText(externalStock);
                    setStockFocused(true);
                  }}
                  onBlur={() => setStockFocused(false)}
                />
              </Anchor>
            </View>
            <View style={styles.moneyHalf}>
              <Anchor field="lowStockThreshold" anchors={anchors}>
                <Field
                  label="حد التنبيه (0 = بلا تنبيه)"
                  value={thresholdFocused ? thresholdText : externalThreshold}
                  onChangeText={(text) => {
                    const digits = normalizeArabicDigits(text)
                      .replace(/[^0-9]/g, "")
                      .slice(0, 10);
                    setThresholdText(digits);
                    onUpdate({
                      lowStockThreshold: integerDraftText(digits, threshold),
                    });
                  }}
                  keyboardType="number-pad"
                  writingDirection="ltr"
                  maxLength={10}
                  disabled={busy}
                  inputRef={anchors.input("lowStockThreshold")}
                  onFocus={() => {
                    setThresholdText(externalThreshold);
                    setThresholdFocused(true);
                  }}
                  onBlur={() => setThresholdFocused(false)}
                />
              </Anchor>
            </View>
          </View>

          {quantityChanged ? (
            <Field
              label={
                initialStock === null
                  ? "سبب الرصيد الافتتاحي (اختياري)"
                  : "سبب تعديل الكمية (يظهر في سجل الحركات)"
              }
              value={draft.inventoryReason ?? ""}
              onChangeText={(inventoryReason) => onUpdate({ inventoryReason })}
              maxLength={PRODUCT_INVENTORY_REASON_MAX_LENGTH}
              disabled={busy}
              placeholder={
                initialStock === null
                  ? "مثلاً: جرد افتتاحي للمخزن"
                  : "مثلاً: وصول شحنة جديدة أو تلف قطعتين"
              }
              hint={
                initialStock === null
                  ? "إن تُرك فارغًا يُسجَّل «رصيد افتتاحي»."
                  : "إن تُرك فارغًا يُسجَّل «تعديل من كتالوج المنتجات»."
              }
            />
          ) : null}
        </>
      ) : (
        <NoteLine text="التتبع متوقف؛ يمكنك ضبط حالة التوفر يدويًا في قسم البيانات والتسعير." />
      )}

      {product?.inventoryTracked ? (
        <ProductMovementsList
          movements={movements}
          isPending={movementsPending}
          isError={movementsError}
          error={movementsErrorValue}
        />
      ) : null}
    </Panel>
  );
}

export function ProductHistoryPanels({
  product,
  publications,
  changes,
  changesPending,
  changesError,
  changesErrorValue,
  onOpenPermalink,
}: {
  product: CatalogProduct;
  publications: readonly PublicationRow[];
  changes: readonly ChangeRow[];
  changesPending: boolean;
  changesError: boolean;
  changesErrorValue: unknown;
  onOpenPermalink: (permalink: string) => void;
}) {
  const colors = useColors();
  return (
    <>
      <Panel>
        <SectionTitle title="سجل النشر" />
        {publications.length ? (
          publications.map((publication) => (
            <View
              key={publication.id}
              style={[styles.row, { borderTopColor: colors.border }]}
            >
              <View style={styles.rowCopy}>
                <Text style={[styles.rowTitle, { color: colors.foreground }]}>
                  {publication.channelLabel}
                </Text>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  {formatArabicDateTime(publication.at) ?? publication.at}
                </Text>
              </View>
              {publication.openable ? (
                <InlineAction
                  label={`فتح منشور ${publication.channelLabel}`}
                  icon="external-link"
                  onPress={() => onOpenPermalink(publication.permalink!)}
                />
              ) : (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  بلا رابط
                </Text>
              )}
            </View>
          ))
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            لم يُنشر هذا المنتج بعد. سيظهر هنا كل نشر مع رابط المنشور.
          </Text>
        )}
        {product.postIds.length ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            مرتبط بـ{formatArabicNumber(product.postIds.length)} منشور في مساحة
            العمل.
          </Text>
        ) : null}
      </Panel>

      <Panel>
        <SectionTitle title="سجل التغييرات" />
        {changes.length ? (
          changes.slice(0, 20).map((change) => (
            <View
              key={change.id}
              style={[styles.row, { borderTopColor: colors.border }]}
            >
              <View style={styles.rowCopy}>
                <Text style={[styles.rowTitle, { color: colors.foreground }]}>
                  {change.label}
                </Text>
                {change.opaque ? null : (
                  <Text
                    style={[styles.transition, { color: colors.foreground }]}
                  >
                    {change.transition}
                  </Text>
                )}
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  {change.sourceLabel} · المنفّذ: {change.actorLabel} ·{" "}
                  {formatArabicDateTime(change.at) ?? change.at}
                </Text>
              </View>
            </View>
          ))
        ) : changesPending ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            جارٍ تحميل سجل التغييرات…
          </Text>
        ) : changesError ? (
          <Text style={[styles.helper, { color: colors.warning }]}>
            {formatUserErrorMessage(
              changesErrorValue,
              "تعذّر تحميل سجل التغييرات.",
            )}
          </Text>
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            لا توجد تغييرات مسجلة بعد. تُسجل هنا كل تعديل ومصدره.
          </Text>
        )}
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  helper: { fontSize: 12, lineHeight: 18, textAlign: "right" },
  factList: { gap: 2 },
  productTitle: {
    fontSize: 20,
    lineHeight: 30,
    fontWeight: "800",
    textAlign: "right",
    writingDirection: "rtl",
  },
  micro: { fontSize: 12, lineHeight: 17, textAlign: "right" },
  body: { fontSize: 14, lineHeight: 22, textAlign: "right" },
  gate: { fontSize: 14, fontWeight: "700", lineHeight: 22, textAlign: "right" },
  noteRow: { alignItems: "flex-start", flexDirection: "row", gap: 6 },
  noteText: { flex: 1, fontSize: 12, lineHeight: 18, textAlign: "right" },
  blockerList: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  blockerChip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  blockerText: { fontSize: 12, fontWeight: "700" },
  sourceBox: { gap: 6, padding: 10, borderRadius: 12, borderWidth: 1 },
  diffBox: { gap: 7, padding: 10, borderRadius: 12, borderWidth: 1 },
  diffRow: { gap: 2 },
  diffLabel: { fontSize: 12, fontWeight: "700", textAlign: "right" },
  diffValues: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
    writingDirection: "rtl",
  },
  transition: {
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "600",
    textAlign: "right",
    writingDirection: "rtl",
  },
  actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  inlineActionButton: { minHeight: 44, justifyContent: "center" },
  inlineAction: { alignItems: "center", flexDirection: "row", gap: 4 },
  inlineActionText: { fontSize: 13, fontWeight: "700" },
  priceLine: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
  },
  price: { fontSize: 20, fontWeight: "800", textAlign: "right" },
  marginChip: {
    fontSize: 12,
    fontWeight: "800",
    borderRadius: 8,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  moneyRow: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  moneyPrice: { flex: 1.15 },
  moneyCurrency: { flex: 1 },
  moneyHalf: { flex: 1 },
  marginBox: { gap: 4, padding: 10, borderRadius: 12, borderWidth: 1 },
  marginTitle: { fontSize: 13, fontWeight: "700", textAlign: "right" },
  readonlyField: { gap: 6 },
  fieldTitle: { fontSize: 14, fontWeight: "600", textAlign: "right" },
  errorText: { fontSize: 12, lineHeight: 18, textAlign: "right" },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  switchCopy: { flex: 1, gap: 3 },
  publicationText: {
    borderRadius: 12,
    fontSize: 14,
    lineHeight: 24,
    padding: 12,
    textAlign: "right",
  },
  mismatchBox: { borderRadius: 12, borderWidth: 1, padding: 10 },
  statRow: { flexDirection: "row", gap: 12 },
  stat: { alignItems: "center", flex: 1, gap: 2 },
  statValue: { fontSize: 18, fontWeight: "800" },
  subheading: {
    fontSize: 13,
    fontWeight: "700",
    paddingTop: 4,
    textAlign: "right",
  },
  row: {
    alignItems: "flex-start",
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    paddingTop: 8,
  },
  rowCopy: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 13, fontWeight: "700", textAlign: "right" },
  rowValue: { fontSize: 13, fontWeight: "700" },
});
