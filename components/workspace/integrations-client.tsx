"use client"

import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useState, useTransition } from "react"
import { AtSign, LoaderCircle, Unplug } from "lucide-react"
import { toast } from "sonner"

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { PrototypeLocale } from "@/lib/copy"
import { branchInstagramCopy } from "@/lib/copy-branch-instagram"
import { confirmInstagramHandle, disconnectGoogleConnection, disconnectInstagramConnection } from "@/lib/workspace/client"
import type { LocationInstagram } from "@/lib/workspace/location-instagram"
import { locationSwitchHref } from "@/lib/workspace/shell"

export interface InstagramBranch {
  businessName: string
  locations: Array<{ slug: string; name: string }>
  selected: { id: string; slug: string; instagram: LocationInstagram } | null
}

export function InstagramHandleForm({ locale, workspaceId, branch }: { locale: PrototypeLocale; workspaceId: string; branch: InstagramBranch }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const text = branchInstagramCopy[locale]
  const selected = branch.selected
  const [current, setCurrent] = useState(selected?.instagram)
  const [value, setValue] = useState(current?.handle ?? "")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [pending, startTransition] = useTransition()
  const disabled = busy || pending
  const unchanged = value.trim().replace(/^@/, "").toLowerCase() === current?.handle

  async function save(handle: string | null) {
    if (!selected || !current || disabled || (handle !== null && (!handle || unchanged))) return
    setBusy(true)
    setError("")
    const result = await confirmInstagramHandle(workspaceId, {
      locationId: selected.id, expectedRevision: current.revision, handle, locale,
    })
    setBusy(false)
    if (!result.ok) {
      const common = COPY[locale]
      const message = result.error === "offline" || result.error === "network" ? common.network
        : result.status === 400 ? text.invalid : result.status === 403 ? common.forbidden
        : result.status === 409 ? text.stale : text.failed
      setError(message)
      if (result.status === 409) {
        toast.error(message)
        startTransition(() => router.refresh())
      }
      return
    }
    const saved = result.data
    setCurrent(saved.handle === null ? { state: "cleared", handle: null, revision: saved.revision }
      : { state: "confirmed", handle: saved.handle, revision: saved.revision })
    setValue(saved.handle ?? "")
    toast.success(saved.handle === null ? text.cleared : text.saved)
    startTransition(() => router.refresh())
  }

  if (!branch.locations.length) return null
  return (
    <form className="integration-actions instagram-handle-form" aria-busy={disabled} onSubmit={event => { event.preventDefault(); void save(value.trim()) }}>
      <div className="field-stack w-full">
        <Label htmlFor="instagram-branch" className="break-words">{branch.businessName} · {text.branch}</Label>
        <select id="instagram-branch" className="min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"
          value={selected?.slug ?? ""} disabled={disabled}
          onChange={event => {
            const href = locationSwitchHref(pathname, params.toString(), event.target.value)
            startTransition(() => router.push(href, { scroll: false }))
          }}>
          {!selected && <option value="" disabled>{text.choose}</option>}
          {branch.locations.map(location => <option key={location.slug} value={location.slug}>{location.name}</option>)}
        </select>
        {selected && current && <>
          {current.state === "conflict" && <p className="limitation-note" role="alert">{text.sync}</p>}
          <Label htmlFor="instagram-handle">{text.label}</Label>
          <Input id="instagram-handle" value={value} disabled={disabled} onChange={event => { setError(""); setValue(event.target.value) }}
            autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128} aria-describedby="instagram-handle-note" />
          <small id="instagram-handle-note" className="limitation-note">{current.state === "never_supplied" ? text.note : text.comparison}</small>
          {error && <p role="alert" tabIndex={-1} ref={node => node?.focus()}>{error}</p>}
          {busy && <p role="status">{text.saving}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="outline" disabled={disabled || !value.trim() || unchanged}>
              {busy ? <LoaderCircle className="animate-spin" /> : <AtSign />} {current.handle ? text.update : text.confirm}
            </Button>
            {(current.handle || current.state === "conflict") && <Button type="button" variant="ghost" disabled={disabled} onClick={() => void save(null)}>{text.clear}</Button>}
          </div>
        </>}
      </div>
    </form>
  )
}

/**
 * Withdraws the Google Business Profile connection -- the control onboarding
 * has always promised ("you can disconnect at any time in settings") and that
 * did not exist until now. Owner only, enforced by the route and by the page,
 * which loads at `minRole: "owner"`.
 *
 * The dialog states exactly what disconnecting does and does not do. It deletes
 * the credential this app stores; it cannot remove Kinnso OS from the owner's
 * Google Account, so it links Google's own permissions page rather than leaving
 * the owner believing more happened than did.
 */
export function GoogleDisconnectButton({ locale, workspaceId }: { locale: PrototypeLocale; workspaceId: string }) {
  const router = useRouter()
  const t = COPY[locale]
  const [busy, setBusy] = useState(false)

  async function disconnect() {
    if (busy) return
    setBusy(true)
    const result = await disconnectGoogleConnection(workspaceId, locale)
    setBusy(false)
    if (!result.ok) {
      toast.error(result.error === "offline" || result.error === "network" ? t.network : result.status === 403 ? t.forbidden : t.disconnectFailed)
      return
    }
    // `disconnected: false` means someone else got there first. The end state
    // the owner asked for still holds, so this is not an error.
    toast.success(result.data.disconnected ? t.disconnected : t.alreadyDisconnected)
    router.refresh()
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><Button variant="outline" disabled={busy}>{busy ? <LoaderCircle className="animate-spin" /> : <Unplug />} {t.disconnect}</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t.disconnectTitle}</AlertDialogTitle>
          <AlertDialogDescription>{t.disconnectNote}</AlertDialogDescription>
        </AlertDialogHeader>
        <p className="limitation-note">{t.googleAccountNote} <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">{t.googleAccountLink}</a></p>
        <AlertDialogFooter><AlertDialogCancel>{t.cancel}</AlertDialogCancel><AlertDialogAction onClick={() => void disconnect()}>{t.disconnect}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * Withdraws the Instagram (Meta Graph) connection installed by P20.1. Owner
 * only, enforced by the route and by the page, which loads at `minRole:
 * "owner"`. The dialog says exactly what disconnecting does: the stored
 * credential is deleted, the connection shows as revoked, and the public
 * handle evidence -- which never depended on this credential -- is untouched.
 */
export function InstagramDisconnectButton({ locale, workspaceId }: { locale: PrototypeLocale; workspaceId: string }) {
  const router = useRouter()
  const t = COPY[locale]
  const [busy, setBusy] = useState(false)

  async function disconnect() {
    if (busy) return
    setBusy(true)
    const result = await disconnectInstagramConnection(workspaceId, locale)
    setBusy(false)
    if (!result.ok) {
      toast.error(result.error === "offline" || result.error === "network" ? t.network : result.status === 403 ? t.forbidden : t.instagramDisconnectFailed)
      return
    }
    // `disconnected: false` means there was nothing usable left to withdraw,
    // which is the end state the owner asked for.
    toast.success(result.data.disconnected ? t.instagramDisconnected : t.instagramAlreadyDisconnected)
    router.refresh()
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><Button variant="outline" disabled={busy}>{busy ? <LoaderCircle className="animate-spin" /> : <Unplug />} {t.disconnect}</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t.instagramDisconnectTitle}</AlertDialogTitle>
          <AlertDialogDescription>{t.instagramDisconnectNote}</AlertDialogDescription>
        </AlertDialogHeader>
        <p className="limitation-note">{t.instagramAccountNote} <a href="https://www.instagram.com/accounts/manage_access/" target="_blank" rel="noreferrer">{t.instagramAccountLink}</a></p>
        <AlertDialogFooter><AlertDialogCancel>{t.cancel}</AlertDialogCancel><AlertDialogAction onClick={() => void disconnect()}>{t.disconnect}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

const COPY = {
  en: {
    disconnect: "Disconnect", cancel: "Cancel",
    disconnectTitle: "Disconnect Google Business Profile?",
    // NOT "stops reading Google evidence": the scan engine never touches
    // oauth_connections -- GBP evidence comes from Google Places New and
    // SerpApi, keyed by GOOGLE_PLACES_KEY / SERPAPI_API_KEY. Saying otherwise
    // would be the same defect this disconnect was built to fix.
    disconnectNote: "The stored credential is deleted. Your workspace, ownership, past scans and reports are unaffected, and scans keep running on public sources. You can reconnect at any time.",
    googleAccountNote: "This removes the credential we hold. To remove Kinnso OS's access from your Google Account as well:",
    googleAccountLink: "Google Account permissions",
    disconnected: "Google Business Profile disconnected.",
    alreadyDisconnected: "That connection was already disconnected.",
    disconnectFailed: "The connection could not be disconnected.",
    instagramDisconnectTitle: "Disconnect Instagram account?",
    instagramDisconnectNote: "The stored Instagram credential is deleted and the connection shows as revoked. Nothing is ever posted automatically. Your public handle and past scans are unaffected, and you can reconnect at any time.",
    instagramAccountNote: "This removes the credential we hold. To remove Kinnso OS's access from your Instagram account as well:",
    instagramAccountLink: "Instagram app permissions",
    instagramDisconnected: "Instagram account disconnected.",
    instagramAlreadyDisconnected: "That Instagram connection was already disconnected.",
    instagramDisconnectFailed: "The Instagram connection could not be disconnected.",
    forbidden: "Only the owner can change integrations.",
    network: "The server could not be reached; try again shortly.",
  },
  "zh-HK": {
    disconnect: "解除連接", cancel: "取消",
    disconnectTitle: "解除 Google 商家檔案連接？",
    disconnectNote: "已儲存的憑證會被刪除。工作台、擁有權、過往掃描及報告不受影響，掃描亦會繼續以公開來源進行。你可以隨時重新連接。",
    googleAccountNote: "這只會刪除我們持有的憑證。如要同時在你的 Google 帳戶移除 Kinnso OS 的存取權：",
    googleAccountLink: "Google 帳戶權限設定",
    disconnected: "已解除 Google 商家檔案連接。",
    alreadyDisconnected: "該連接已經解除。",
    disconnectFailed: "未能解除連接。",
    instagramDisconnectTitle: "解除 Instagram 帳號連接？",
    instagramDisconnectNote: "已儲存的 Instagram 憑證會被刪除，連接會顯示為已撤銷。不會自動發佈任何內容。你的公開帳號及過往掃描不受影響，你可以隨時重新連接。",
    instagramAccountNote: "這只會刪除我們持有的憑證。如要同時在你的 Instagram 帳戶移除 Kinnso OS 的存取權：",
    instagramAccountLink: "Instagram 應用程式權限",
    instagramDisconnected: "已解除 Instagram 帳號連接。",
    instagramAlreadyDisconnected: "該 Instagram 連接已經解除。",
    instagramDisconnectFailed: "未能解除 Instagram 連接。",
    forbidden: "只有店主可以更改連接設定。",
    network: "無法連接伺服器，請稍後再試。",
  },
  "zh-TW": {
    disconnect: "解除連接", cancel: "取消",
    disconnectTitle: "解除 Google 商家檔案連接？",
    disconnectNote: "已儲存的憑證會被刪除。工作台、擁有權、過往掃描與報告不受影響，掃描也會繼續以公開來源進行。你可以隨時重新連接。",
    googleAccountNote: "這只會刪除我們保存的憑證。若要同時在你的 Google 帳戶移除 Kinnso OS 的存取權：",
    googleAccountLink: "Google 帳戶權限設定",
    disconnected: "已解除 Google 商家檔案連接。",
    alreadyDisconnected: "該連接已經解除。",
    disconnectFailed: "無法解除連接。",
    instagramDisconnectTitle: "解除 Instagram 帳號連接？",
    instagramDisconnectNote: "已儲存的 Instagram 憑證會被刪除，連接會顯示為已撤銷。不會自動發布任何內容。你的公開帳號與過往掃描不受影響，你可以隨時重新連接。",
    instagramAccountNote: "這只會刪除我們保存的憑證。若要同時在你的 Instagram 帳戶移除 Kinnso OS 的存取權：",
    instagramAccountLink: "Instagram 應用程式權限",
    instagramDisconnected: "已解除 Instagram 帳號連接。",
    instagramAlreadyDisconnected: "該 Instagram 連接已經解除。",
    instagramDisconnectFailed: "無法解除 Instagram 連接。",
    forbidden: "只有店家負責人可以更改連接設定。",
    network: "無法連線至伺服器，請稍後再試。",
  },
} as const satisfies Record<PrototypeLocale, Record<string, string>>
