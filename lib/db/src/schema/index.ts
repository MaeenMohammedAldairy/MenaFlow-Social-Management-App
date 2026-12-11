// Export your models here. Add one export per file
// export * from "./posts.ts";
//
// Each model/table should ideally be split into different files.
// Each model/table should define a Drizzle table, insert schema, and types:
//
//   import { pgTable, text, serial } from "drizzle-orm/pg-core";
//   import { createInsertSchema } from "drizzle-zod";
//   import { z } from "zod/v4";
//
//   export const postsTable = pgTable("posts", {
//     id: serial("id").primaryKey(),
//     title: text("title").notNull(),
//   });
//
//   export const insertPostSchema = createInsertSchema(postsTable).omit({ id: true });
//   export type InsertPost = z.infer<typeof insertPostSchema>;
//   export type Post = typeof postsTable.$inferSelect;

export * from "./social.ts";
export * from "./whatsapp-content.ts";
export * from "./posts.ts";
export * from "./post-analytics.ts";
export * from "./meta-inbox.ts";
export * from "./inbound-webhook.ts";
export * from "./meta-order-intake.ts";
export * from "./workspaces.ts";
export * from "./products.ts";
export * from "./subscriptions.ts";
export * from "./operator-audit.ts";
export * from "./orders.ts";
export * from "./whatsapp-orders.ts";
export * from "./client-error-reports.ts";
export * from "./notifications.ts";
export * from "./whatsapp-webhook-inbox.ts";
