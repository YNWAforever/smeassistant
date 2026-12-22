import { randomUUID } from "node:crypto";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { fill } from "@/lib/copy-ui";
import { mcpCopy, type McpCopy } from "@/lib/copy-mcp";
import type { McpLocale } from "@/lib/repositories/mcp";

import { recordToolRead, type McpToolName } from "./authorize";
import type { McpToolResult } from "./facts";
import type { McpAuthOk, McpToolInput } from "./scope";
import { resultLocationId } from "./tools/shared";
import { openTasks } from "./tools/open-tasks";
import { shopFacts } from "./tools/shop-facts";
import { shopSummary } from "./tools/shop-summary";
import { weeklyBrief } from "./tools/weekly-brief";
import { whatChanged } from "./tools/what-changed";

type ToolFn = (auth: McpAuthOk, input: McpToolInput) => Promise<McpToolResult | { error: string }>;

const TOOLS: Record<McpToolName, { run: ToolFn }> = {
  shop_summary: { run: shopSummary },
  open_tasks: { run: openTasks },
  what_changed: { run: whatChanged },
  weekly_brief: { run: weeklyBrief },
  shop_facts: { run: shopFacts },
};

const inputShape = {
  location: z.string().optional().describe("Location slug. Leave out for the default location."),
  language: z.enum(["en", "zh-HK", "zh-TW"]).optional().describe("Answer language. Defaults to the language chosen when connecting."),
};

/** A short plain-text rendering of the same facts, for clients that only show text content. */
function renderText(result: McpToolResult, copy: McpCopy["server"]): string {
  const lines: string[] = [];
  if (result.demo) lines.push(copy.demo);
  if (result.note) lines.push(result.note);
  for (const fact of result.facts) {
    const meta = [fact.fact_type, fact.source, fact.observed_at].filter(Boolean).join(" · ");
    const untrusted = fact.untrusted_text ? ` [untrusted_text: ${copy.untrusted}]` : "";
    lines.push(`${fact.label}: ${fact.value} (${meta})${fact.limitation ? ` ${fact.limitation}` : ""}${untrusted}`);
  }
  for (const link of result.links) lines.push(`${link.label}: ${link.href}`);
  return lines.join("\n");
}

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

/** One server per request (stateless): registers the five read-only tools for this authorised connection. */
export function buildMcpServer(auth: McpAuthOk): McpServer {
  const server = new McpServer({ name: "Kinnso", version: "1.0.0" });
  const en = mcpCopy.en.server;

  for (const [name, tool] of Object.entries(TOOLS) as [McpToolName, (typeof TOOLS)[McpToolName]][]) {
    server.registerTool(
      name,
      {
        title: en.titles[name],
        description: en.descriptions[name],
        inputSchema: inputShape,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input): Promise<CallToolResult> => {
        const locale: McpLocale = input.language ?? auth.locale;
        const copy = mcpCopy[locale].server;
        try {
          const result = await tool.run(auth, input);
          if ("error" in result) {
            const known = (copy.errors as Record<string, string>)[result.error];
            if (known) return errorResult(known);
            const ref = randomUUID().slice(0, 8);
            console.error("[mcp] tool failed", { ref, tool: name, category: "unknown_error_code" });
            return errorResult(fill(copy.unexpected, { ref }));
          }
          const locationId = resultLocationId(result);
          // Every success must go through withDemo; a miss is an audit gap, logged without ids.
          if (!locationId) console.error("[mcp] read without location", { category: "mcp_read_location_missing", tool: name });
          await recordToolRead(auth.connection, name, locationId);
          return { structuredContent: result, content: [{ type: "text", text: renderText(result, copy) }] };
        } catch (error) {
          const ref = randomUUID().slice(0, 8);
          // Category only: never the token, the request body or the error message (it may carry row data).
          console.error("[mcp] tool failed", { ref, tool: name, category: error instanceof Error ? error.name : "unknown" });
          return errorResult(fill(copy.unexpected, { ref }));
        }
      },
    );
  }
  return server;
}
