"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"
import { toast } from "sonner"

import { PageIntro } from "@/components/product-ui"
import { EmptyState } from "@/components/kinnso/states"
import { Button } from "@/components/ui/button"
import { copy, type PrototypeLocale } from "@/lib/copy"
import { mcpCopy } from "@/lib/copy-mcp"
import { fill } from "@/lib/copy-ui"
import { formatDateTime } from "@/lib/workspace/format"
import { disconnectAiConnection } from "@/lib/workspace/client"

export type ConnectedAiRow = { id: string; appName: string; createdAt: string; lastUsedAt: string | null; memberEmail: string | null }

/**
 * Settings > Connected AIs (spec §6). The server decides which rows a viewer
 * gets (own for a member, everyone's for the owner); `memberEmail` is set only
 * on someone else's row. The route re-checks who may disconnect what.
 */
export function ConnectedAis({ locale, workspaceId, workspaceName, timezone, connections }: { locale: PrototypeLocale; workspaceId: string; workspaceName: string; timezone: string; connections: ConnectedAiRow[] }) {
  const router = useRouter()
  const c = mcpCopy[locale].connected
  const [busyId, setBusyId] = useState<string | null>(null)

  async function disconnect(row: ConnectedAiRow) {
    if (busyId) return
    setBusyId(row.id)
    const result = await disconnectAiConnection(workspaceId, row.id)
    setBusyId(null)
    if (!result.ok && result.status !== 404) { toast.error(c.failed); return }
    toast.success(fill(c.toast, { app: row.appName }))
    router.refresh()
  }

  return (
    <div className="destination-page">
      <PageIntro title={c.title} description={c.lead} />
      {connections.length === 0 ? (
        <EmptyState locale={locale} title={c.emptyTitle} body={c.emptyBody} />
      ) : (
        <ul className="destination-list">
          {connections.map((row) => (
            <li key={row.id} className="destination-row">
              <div className="destination-text">
                <strong>{row.appName}</strong>
                <small>{fill(c.workspace, { name: workspaceName })}</small>
                <small>{row.memberEmail ? fill(c.member, { email: row.memberEmail }) : c.you}</small>
                <small>{fill(c.connectedOn, { date: formatDateTime(row.createdAt, locale, timezone, "date") })}</small>
                <small>{row.lastUsedAt ? fill(c.lastRead, { date: formatDateTime(row.lastUsedAt, locale, timezone) }) : c.neverRead}</small>
              </div>
              <Button type="button" variant="outline" className="min-h-11" disabled={busyId !== null} aria-label={`${c.disconnect}: ${row.appName}`} onClick={() => disconnect(row)}>
                {busyId === row.id ? c.disconnecting : c.disconnect}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
