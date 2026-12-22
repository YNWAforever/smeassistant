import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { recoverCampaignUsage } from "../../lib/operations/campaign-recovery";

const [statement, signatureFile, flag, ...extra] = process.argv.slice(2);
if (statement === "--help") {
  console.log("Usage: pnpm ops:campaign-recovery <statement.json> <signature.bin> [--apply]\nDefault: read-only. See docs/operations/campaign-recovery.md.");
} else {
  const { CAMPAIGN_RECOVERY_DATABASE_URL: connectionString, CAMPAIGN_RECOVERY_OPERATOR_ID: operatorId,
    CAMPAIGN_RECOVERY_PUBLIC_KEY_FILE: keyFile, OPERATOR_EMAILS: allowlist } = process.env;
  if (!statement || !signatureFile || extra.length || (flag !== undefined && flag !== "--apply") ||
      !connectionString || !operatorId || !keyFile || !allowlist) {
    console.error("Missing or invalid operator configuration or arguments. See --help.");
    process.exitCode = 2;
  } else {
    const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10000, application_name: "sme-campaign-recovery" });
    try {
      const result = await recoverCampaignUsage(pool, {
        payload: readFileSync(statement, "utf8"), signature: readFileSync(signatureFile).toString("base64"),
      }, { operatorId, publicKey: readFileSync(keyFile, "utf8"), allowlist }, flag === "--apply");
      console.log(JSON.stringify(result));
    } catch {
      // Neither input validation errors nor database diagnostics belong in operator console history.
      console.error("Settlement could not be confirmed. Check evidence and the recorded state before taking further action.");
      process.exitCode = 1;
    } finally {
      await pool.end();
    }
  }
}
