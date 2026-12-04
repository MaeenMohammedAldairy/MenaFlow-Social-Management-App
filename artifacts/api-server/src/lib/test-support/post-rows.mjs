/**
 * Row factories shared by the post-publish tests.
 *
 * `mena_posts` has no database-level constraints on `status` or `channels`, so
 * a test that builds a partial row is a test that can pass against a shape the
 * database would never hold. These factories carry every column the publish
 * paths read.
 */

import { randomUUID } from "node:crypto";
import { workspaceMediaKey } from "../product-utils.ts";

export const BASE_META_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "read_insights",
  "instagram_basic",
  "instagram_manage_insights",
  "instagram_content_publish",
];

export function postRow(overrides = {}) {
  return {
    id: "post-1",
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    title: "عنوان المنشور",
    body: "نص المنشور",
    channels: ["facebook"],
    status: "draft",
    sourceType: "manual",
    sourceMessageId: null,
    sourceGroupJid: null,
    sourceText: null,
    sourceMessageDate: null,
    mediaUrls: [],
    metadata: {},
    autoPublish: false,
    autoPublishChannels: [],
    publishResults: {},
    scheduledAt: null,
    error: null,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
    ...overrides,
  };
}

export function connectionRow(overrides = {}) {
  return {
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    pageId: "page-1",
    pageName: "صفحة المتجر",
    encryptedPageAccessToken: "encrypted",
    instagramUserId: "ig-1",
    instagramUsername: "store",
    grantedPermissions: [...BASE_META_SCOPES],
    authorizationVerifiedAt: new Date("2026-11-01T00:00:00.000Z"),
    accessTokenExpiresAt: null,
    connectedAt: new Date("2026-11-01T00:00:00.000Z"),
    ...overrides,
  };
}

/**
 * A product media id that resolves for `workspaceId`. `productMediaInfo` is a
 * pure function of the id and the workspace, so no file has to exist for the
 * readiness check to count it as available.
 */
export function productMediaId(
  workspaceId = "workspace-1",
  extension = "jpg",
  mediaType = "image",
) {
  return `product-media-${mediaType}-${workspaceMediaKey(workspaceId)}-${randomUUID()}-${extension}`;
}

/** A product media id that belongs to some other workspace. */
export function foreignProductMediaId(extension = "jpg") {
  return productMediaId("workspace-2", extension);
}
