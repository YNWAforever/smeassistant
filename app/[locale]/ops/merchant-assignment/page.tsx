import { notFound, redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db/transaction";
import { getPool } from "@/lib/db/client";
import { pilotMerchant } from "@/lib/ops/pilot-merchant";
import { claimsRepository } from "@/lib/repositories/claims";

/**
 * The first real pilot merchant's workspace, created by the one preconfigured
 * staff account from reviewed configuration. Two limits keep this narrow: the
 * single fixed key admits at most one workspace for the whole deployment, and
 * every business field comes from configuration rather than the request. The
 * owner row starts as a pending invitation, so the merchant's own address binds
 * it on their first verified sign-in instead of staff acting as them.
 *
 * The confirming staff account also joins as an accepted manager, named in the
 * audit payload. The weekly pilot email needs a member whose inbox staff read,
 * and this is the only way to have one without inventing a second account.
 */
const decisionKey = "pilot:merchant:hk:first:assignment";

async function authorizedStaff() {
  const [staff, , ...extra] = (process.env.PILOT_ASSIGNMENT_USER_IDS ?? "").split(",");
  if (extra.length || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(staff ?? "")) notFound();
  const user = await getUser();
  if (!user?.verified || user.id !== staff) notFound();
  return staff;
}

async function staffAddress(db: Pick<ReturnType<typeof getPool>, "query">, staff: string) {
  return (await db.query<{ email: string }>("SELECT email FROM app_users WHERE id=$1", [staff])).rows[0]?.email ?? null;
}

async function assign() {
  "use server";
  const staff = await authorizedStaff();
  const merchant = pilotMerchant();
  if (!merchant) notFound();
  await withTransaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [decisionKey]);
    const previous = await db.query("SELECT 1 FROM audit_events WHERE idempotency_key=$1", [decisionKey]);
    if (previous.rowCount) return;
    const email = await staffAddress(db, staff);
    if (!email) throw new Error("pilot_staff_unavailable");
    // A self-operated shop lists the staff account as the owner. member rows are
    // unique per (workspace, lower(email)), so that shop gets one row, not two.
    const observer = email.toLowerCase() === merchant.ownerEmail ? undefined : { userId: staff, email };
    const workspace = await claimsRepository.createWorkspaceWithPendingOwner({ businessName: merchant.name, industry: merchant.industry, district: merchant.district, market: "hk", ownerEmail: merchant.ownerEmail }, observer, db);
    // A real merchant workspace: never internal, never demo, and counted in the
    // owner's own Hong Kong period like any other shop.
    await db.query("UPDATE workspaces SET is_internal=false, is_demo=false, timezone='Asia/Hong_Kong' WHERE id=$1", [workspace.id]);
    const payload = { owner_email: merchant.ownerEmail, purpose: "pilot_merchant_hk", consent: merchant.consent, ...(observer ? { staff_observer_user_id: staff } : {}) };
    await db.query("INSERT INTO audit_events(workspace_id,actor_type,actor_id,event,entity_type,entity_id,payload,idempotency_key) VALUES($1,'user',$2,'workspace.assigned','workspace',$1,$3,$4)", [workspace.id, staff, payload, decisionKey]);
  });
  redirect("/zh-HK/ops/merchant-assignment");
}

export default async function MerchantAssignment() {
  const staff = await authorizedStaff();
  const merchant = pilotMerchant();
  if (!merchant) notFound();
  const db = getPool();
  const assigned = await db.query("SELECT 1 FROM audit_events WHERE idempotency_key=$1 AND actor_id=$2 AND payload->>'owner_email'=$3", [decisionKey, staff, merchant.ownerEmail]);
  const email = await staffAddress(db, staff);
  if (!email) notFound();
  return <main lang="zh-HK"><h1>首個真實試點商戶指派</h1><p>商戶：{merchant.name}</p><p>地區：{merchant.district}</p><p>行業：{merchant.industry}</p><p>店主（首次登入後成為擁有者）：{merchant.ownerEmail}</p>{email.toLowerCase() === merchant.ownerEmail ? <p>自營店鋪：店主與確認指派的職員是同一個帳戶，只會建立一列成員。</p> : <p>試點觀察員（已接受的管理員）：{email}</p>}<p>同意依據：{merchant.consent}</p>{assigned.rowCount ? <p>已完成指派。店主可以用上述電郵登入；店主與觀察員都可各自開啟每週電郵。</p> : <form action={assign}><button type="submit">確認建立此商戶工作台並指派擁有者</button></form>}</main>;
}
