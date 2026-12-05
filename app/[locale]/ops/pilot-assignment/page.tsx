import { notFound, redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db/transaction";
import { getPool } from "@/lib/db/client";
import { claimsRepository } from "@/lib/repositories/claims";

const decisionKey = "pilot:internal-hk:g0:assignment";
const workspaceName = "Kinnso HK Internal Pilot";

async function authorizedPair() {
  const [staff, owner, ...extra] = (process.env.PILOT_ASSIGNMENT_USER_IDS ?? "").split(",");
  if (extra.length || ![staff, owner].every(id => /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id ?? "")) || staff === owner) notFound();
  const user = await getUser();
  if (!user?.verified || user.id !== staff) notFound();
  return { staff, owner };
}

async function assign() {
  "use server";
  const pair = await authorizedPair();
  await withTransaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [decisionKey]);
    const previous = await db.query("SELECT 1 FROM audit_events WHERE idempotency_key=$1", [decisionKey]);
    if (previous.rowCount) return;
    const result = await db.query<{email: string}>("SELECT email FROM app_users u WHERE id=$1 AND EXISTS (SELECT 1 FROM auth_identities WHERE user_id=u.id AND provider='neon') FOR UPDATE", [pair.owner]);
    if (result.rowCount !== 1) throw new Error("pilot_owner_unavailable");
    const workspace = await claimsRepository.createWorkspaceWithOwner({ ownerUserId: pair.owner, ownerEmail: result.rows[0].email, businessName: workspaceName, market: "hk", industry: null, district: null }, db);
    await db.query("UPDATE workspaces SET is_internal=true, timezone='Asia/Hong_Kong' WHERE id=$1", [workspace.id]);
    await db.query("INSERT INTO audit_events(workspace_id,actor_type,actor_id,event,entity_type,entity_id,payload,idempotency_key) VALUES($1,'user',$2,'workspace.assigned','workspace',$1,$3,$4)", [workspace.id, pair.staff, { owner_user_id: pair.owner, purpose: "internal_hk_pilot" }, decisionKey]);
  });
  redirect("/zh-HK/ops/pilot-assignment");
}

export default async function PilotAssignment() {
  const pair = await authorizedPair();
  const db = getPool();
  const assigned = await db.query("SELECT 1 FROM audit_events WHERE idempotency_key=$1 AND actor_id=$2 AND payload->>'owner_user_id'=$3", [decisionKey, pair.staff, pair.owner]);
  const owner = await db.query<{email:string}>("SELECT email FROM app_users WHERE id=$1", [pair.owner]);
  if (!owner.rows[0]) notFound();
  return <main lang="zh-HK"><h1>香港內部測試工作台指派</h1><p>工作台名稱：{workspaceName}</p><p>擁有者：{owner.rows[0].email}</p>{assigned.rowCount ? <p>已完成指派。店主可以開啟工作台。</p> : <form action={assign}><button type="submit">確認建立工作台並指派給上述擁有者</button></form>}</main>;
}
