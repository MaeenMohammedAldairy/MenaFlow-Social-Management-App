/**
 * post-channels.ts
 *
 * The channel vocabulary of a post, in one place.
 *
 * `normalizeChannels` used to live in `routes/posts-domain.ts`, which meant every
 * caller that only wanted to read a post's channels — the scheduled-posts worker,
 * the publish-recovery worker — had to import a route module, and with it the
 * whole publish engine, to do it. The two filters below are the only two
 * questions ever asked of `posts.channels`: "what did the merchant pick" and
 * "which of those can Meta publish to".
 */

const SUPPORTED_CHANNELS = ["instagram", "facebook", "whatsapp"] as const;

/** A channel a post can carry. `whatsapp` is a source/review channel, never a publish target. */
export type PostChannel = (typeof SUPPORTED_CHANNELS)[number];

/** The channels `publishPostToMeta` can send to. */
export type PublishableChannel = "facebook" | "instagram";

/**
 * The post's channels: trimmed, lower-cased, de-duplicated, and limited to the
 * channels this product knows. Anything else in the JSON array is dropped rather
 * than rejected, so a row written by an older client cannot make a post
 * unpublishable.
 */
export function normalizeChannels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const list = value
    .map((item) => (typeof item === "string" ? item.trim().toLowerCase() : ""))
    .filter((item): item is string => Boolean(item));
  return [
    ...new Set(
      list.filter((item): item is PostChannel =>
        (SUPPORTED_CHANNELS as readonly string[]).includes(item),
      ),
    ),
  ];
}

/** `normalizeChannels` narrowed to the channels Meta publishing accepts. */
export function publishableChannels(value: unknown): PublishableChannel[] {
  return normalizeChannels(value).filter(
    (item): item is PublishableChannel =>
      item === "facebook" || item === "instagram",
  );
}
