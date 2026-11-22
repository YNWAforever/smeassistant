import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, jsonb, check, pgPolicy } from "drizzle-orm/pg-core";
import { workspaces } from "./business";

export const workspaceBillingCheckouts = pgTable("workspace_billing_checkouts", {
  workspaceId: uuid("workspace_id").primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
  attemptId: uuid("attempt_id").notNull().defaultRandom().unique(),
  checkoutParams: jsonb("checkout_params").notNull(),
  stripeSessionId: text("stripe_session_id").unique(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, (t) => [
  check("workspace_billing_checkouts_checkout_params_check", sql`jsonb_typeof(${t.checkoutParams}) = 'object'`),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();
