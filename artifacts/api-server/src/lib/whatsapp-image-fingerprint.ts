/**
 * whatsapp-image-fingerprint.ts
 *
 * What a model can say about one product photo, and nothing else.
 *
 * Grouping used to decide which text belongs with which picture from time and
 * sender alone. That works for one offer at a time and fails the moment a
 * merchant posts five offers in the same minute: the last text claims every
 * photo, and a photo of a wardrobe is offered to a hair brush. The picture
 * itself is the missing evidence, and this module is the contract for reading
 * it — a brand, a model code, the words printed on the image, and a short
 * category — without asking the model to guess a product name or a price.
 *
 * The answer is a *description of the image*, never a product: extraction still
 * owns names, prices and facts, and still grounds them. A fingerprint only has
 * to be comparable with the text of an ad, which is why every field is either a
 * literal reading or a short label.
 *
 * The same photo is often forwarded into several groups. A fingerprint is keyed
 * by the image's `sha256`, so it is read once and reused.
 */

import { collapseWhitespace, stripEmoji } from "./arabic-text.ts";
import { createHash } from "node:crypto";
import { normalizeArabicDigits } from "./arabic-digits.ts";

// Derived locally. Never copy model, price or OCR across a perceptual match:
// identical packaging may have different model numbers in small print.
export async function perceptualHash(bytes: Buffer): Promise<string | null> {
  const { default: sharp } = await import("sharp");
  const pixels = await sharp(bytes, { limitInputPixels: 40_000_000 })
    .rotate().flatten({background:"white"}).greyscale().resize(9,8,{fit:"fill"}).raw().toBuffer();
  let bits = 0n;
  let edges = 0;
  for (let i=0; i<72; i++) {
    if (i%9 === 8) continue;
    const difference = pixels[i] - pixels[i+1];
    if (Math.abs(difference)>5) edges++;
    bits = (bits << 1n) | BigInt(difference > 0);
  }
  return edges < 8 ? null : bits.toString(16).padStart(16,"0");
}

export function similarPhoto(a?: string, b?: string) {
  if (!a || !b || !/^[0-9a-f]{16}$/.test(a) || !/^[0-9a-f]{16}$/.test(b)) return false;
  let delta = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  for (let n=0; delta; n++) {
    if (n >= 5) return false;
    delta &= delta - 1n;
  }
  return true;
}

export function printedSpecifications(text: string) {
  const normalized = normalizeArabicDigits(text);
  const specs: Record<string,number|string> = {};
  for (const [field, pattern] of [
    ["speedRPM", /(\d+)\s*(?:rpm\b|دورة في الدقيقة)/gi],
    ["batteryMAh", /(\d+)\s*mah\b/gi],
    ["powerW", /(\d+)\s*(?:w(?:atts?)?\b|واط|وات)/gi],
    ["voltageV", /(\d+)\s*(?:v\b|فولت)/gi],
    ["capacityGB", /(\d+)\s*(?:gb\b|جيجابايت)/gi],
    ["durationMinutes", /(\d+)\s*(?:min(?:utes?)?\b|دقيقة)/gi],
    ["quantity", /(\d+)\s*(?:pcs?\b|قطعة|قطع)/gi],
    ["waterResistance", /\b(ip\s*[x0-9]\s*\d)\b/gi],
    ["dimensions", /(\d+(?:\s*[x×]\s*\d+){1,2}\s*(?:cm|mm|سم|مم))/gi],
  ] as const) {
    const values = new Set([...normalized.matchAll(pattern)].filter(m => !/[.,\d]/.test(normalized[m.index!-1] ?? "")).map(m=>m[1].replace(/\s/g,"").toUpperCase()));
    if (values.size !== 1) continue;
    const [value] = values;
    specs[field] = /^\d+$/.test(value) ? Number(value) : value;
  }
  return specs;
}



/** Bump when the instruction or the schema changes: stored rows are versioned. */
export const WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION = "whatsapp-image-fingerprint-v1";

export type WhatsAppImageFingerprint = {
  /** Brand written on the image («dSP», «Alex First»), or null. */
  brand: string | null;
  /** Model or product code written on the image («G-10028»), or null. */
  model: string | null;
  /** Everything readable in the image, verbatim. */
  visibleText: string;
  /** A short Arabic noun for what the image shows («مشط كهربائي للشعر»). */
  category: string;
  colors: string[];
  /** A logo or brand card with no product in it. */
  isLogoOnly: boolean;
  /** False for a screenshot, a chat, or a price list with no product. */
  isProduct: boolean;
  perceptualHash?: string;
  specifications?: Record<string,number|string>;
};

const MAX_VISIBLE_TEXT_LENGTH = 600;
const MAX_LABEL_LENGTH = 60;
const MAX_CATEGORY_LENGTH = 40;
const MAX_COLORS = 6;

export const WHATSAPP_IMAGE_FINGERPRINT_INSTRUCTION = `أنت قارئ صور إعلانات منتجات. تصف ما تراه في كل صورة فقط، ولا تخمّن.
أعد JSON فقط بهذا الشكل:
{"images":[{"index":0,"brand":null,"model":null,"visibleText":"","category":"","colors":[],"isLogoOnly":false,"isProduct":true}]}
القواعد:
- index: ترتيب الصورة كما أرسلت، يبدأ من 0. عنصر واحد لكل صورة.
- brand: اسم العلامة التجارية المكتوب على الصورة نفسها (مثل dSP أو Alex First)، وإلا null.
- model: رمز الموديل أو الكود المكتوب على الصورة (مثل G-10028)، وإلا null.
- visibleText: كل نص مقروء في الصورة حرفياً كما هو، مفصولاً بمسافة. لا تضف كلمة من عندك.
- category: اسم عربي قصير لما تظهره الصورة (فرشاة شعر، حافظات طعام، جهاز تدليك، دولاب ملابس).
- colors: الألوان الظاهرة في الصورة، قائمة قصيرة.
- isLogoOnly: true إذا كانت الصورة شعاراً أو بطاقة علامة بلا منتج.
- isProduct: false إذا كانت لقطة شاشة أو محادثة أو قائمة أسعار بلا منتج.
لا تستنتج اسم المنتج ولا سعره من خارج الصورة.`;

export const WHATSAPP_IMAGE_FINGERPRINT_USER_TEXT =
  "اقرأ الصور المرفقة بالترتيب وأعد JSON فقط، عنصر واحد لكل صورة.";

/** Gemini's structured-output schema for one call of up to four images. */
export const WHATSAPP_IMAGE_FINGERPRINT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    images: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          index: { type: "integer" },
          brand: { anyOf: [{ type: "string" }, { type: "null" }] },
          model: { anyOf: [{ type: "string" }, { type: "null" }] },
          visibleText: { type: "string" },
          category: { type: "string" },
          colors: { type: "array", items: { type: "string" } },
          isLogoOnly: { type: "boolean" },
          isProduct: { type: "boolean" },
        },
        required: [
          "index",
          "brand",
          "model",
          "visibleText",
          "category",
          "colors",
          "isLogoOnly",
          "isProduct",
        ],
      },
    },
  },
  required: ["images"],
};

function cleanLabel(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = collapseWhitespace(stripEmoji(value.normalize("NFKC"))).slice(0, max);
  return text || null;
}

function cleanFingerprint(value: unknown): WhatsAppImageFingerprint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const colors = Array.isArray(raw.colors)
    ? raw.colors
        .map((color) => cleanLabel(color, MAX_LABEL_LENGTH))
        .filter((color): color is string => Boolean(color))
        .slice(0, MAX_COLORS)
    : [];
  const visibleText = cleanLabel(raw.visibleText, MAX_VISIBLE_TEXT_LENGTH) ?? "";
  const specifications = printedSpecifications(visibleText);
  const label = cleanLabel(raw.model, MAX_LABEL_LENGTH);
  const digits = normalizeArabicDigits(label ?? "");
  // A provider occasionally puts the bare RPM or wattage into `model`.
  // An explicit model label can disambiguate a coincidentally equal value.
  const specOnly = /^\d+$/.test(digits) && Object.values(specifications).includes(Number(digits)) &&
    !new RegExp(`(?:model|sku|موديل|كود)\\s*[:#-]?\\s*${digits}(?!\\d)`,"iu").test(normalizeArabicDigits(visibleText));
  return {
    ...(Object.keys(specifications).length ? {specifications} : {}),
    ...(typeof raw.perceptualHash === "string" && /^[a-f0-9]{16}$/.test(raw.perceptualHash) ? {perceptualHash:raw.perceptualHash} : {}),
    brand: cleanLabel(raw.brand, MAX_LABEL_LENGTH),
    model: specOnly ? null : label,
    visibleText,
    category: cleanLabel(raw.category, MAX_CATEGORY_LENGTH) ?? "",
    colors: [...new Set(colors)],
    isLogoOnly: raw.isLogoOnly === true,
    // A missing flag is not a reason to drop a photo: only an explicit
    // «this is not a product» keeps it out of grouping.
    isProduct: raw.isProduct !== false,
  };
}

/**
 * The model's answer as one fingerprint per image, in the order the images
 * were sent. A position the model left out — or answered with something that is
 * not an object — is `null`, so the caller can tell «nothing readable» from
 * «never answered» and never shifts a reading onto the wrong photo.
 */
export function normalizeWhatsAppImageFingerprints(
  content: string,
  imageCount: number,
): (WhatsAppImageFingerprint | null)[] {
  const result: (WhatsAppImageFingerprint | null)[] = Array.from(
    { length: imageCount },
    () => null,
  );
  if (imageCount <= 0) return result;
  const trimmed = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  const arrayStart = trimmed.indexOf("[");
  const arrayEnd = trimmed.lastIndexOf("]");
  const json = arrayStart >= 0 && arrayEnd > arrayStart && (start < 0 || arrayStart < start)
    ? trimmed.slice(arrayStart, arrayEnd + 1)
    : start >= 0 && end > start
      ? trimmed.slice(start, end + 1)
      : trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return result;
  }
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { images?: unknown }).images)
      ? (parsed as { images: unknown[] }).images
      : null;
  if (!items) return result;
  items.forEach((item, position) => {
    if (!item || typeof item !== "object") return;
    const raw = item as { index?: unknown };
    const index = raw.index === undefined ? position : raw.index;
    if (typeof index !== "number" || !Number.isInteger(index)) return;
    if (index < 0 || index >= imageCount || result[index]) return;
    // Defaults alone turn {} into a seemingly valid product. An explicit
    // classification (including non-product) is useful even without text.
    const reading = cleanFingerprint(item);
    if (!reading) return;
    const fields = item as Record<string, unknown>;
    if (!reading.brand && !reading.model && !reading.visibleText &&
        !reading.category && !reading.colors.length &&
        typeof fields.isProduct !== "boolean" && !reading.isLogoOnly) return;
    result[index] = reading;
  });
  return result;
}

/**
 * A stored row is data, not a contract: it may have been written by an older
 * prompt version or by a hand-run script. It is read back through the same
 * cleaner, and anything that is not a fingerprint is refused.
 */
export function parseStoredWhatsAppImageFingerprint(
  value: unknown,
): WhatsAppImageFingerprint | null {
  return cleanFingerprint(value);
}

/**
 * The key a fingerprint is cached under: the media row's own content hash when
 * the downloader recorded one, otherwise the hash of the bytes just read.
 */
export function imageFingerprintKey(
  storedSha256: string | null | undefined,
  buffer?: Buffer,
): string | null {
  const stored = storedSha256?.trim().toLowerCase();
  if (stored && /^[0-9a-f]{64}$/.test(stored)) return stored;
  return buffer ? createHash("sha256").update(buffer).digest("hex") : null;
}

export type WhatsAppVisionGroupingMode = "off" | "shadow" | "live";

function flagEnabled(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function flagDisabled(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "false" || normalized === "0" || normalized === "no";
}

/**
 * Content-based grouping is part of the product, not an option: it is on with
 * no configuration at all, so a deployment needs no new environment variable to
 * group photos with the ads they belong to.
 *
 * Two flags exist for the cases where an operator wants something else, and
 * both are optional:
 *
 * - `WHATSAPP_VISION_GROUPING_SHADOW=true` — a dry run: saved fingerprints are read and
 *   the decisions are logged, but no association is written.
 * - `WHATSAPP_VISION_GROUPING_ENABLED=false` — the pass is skipped entirely
 *   and no image is sent to a model for grouping.
 *
 * Shadow wins over everything, so a trial never depends on the other flag.
 */
export function visionGroupingMode(
  env: NodeJS.ProcessEnv = process.env,
): WhatsAppVisionGroupingMode {
  if (flagEnabled(env.WHATSAPP_VISION_GROUPING_SHADOW)) return "shadow";
  if (flagDisabled(env.WHATSAPP_VISION_GROUPING_ENABLED)) return "off";
  return "live";
}
