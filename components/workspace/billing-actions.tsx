"use client"

import { useState } from "react"
import { CreditCard } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { copy, type PrototypeLocale } from "@/lib/copy"
import { createOwnerBillingLink } from "@/lib/owner/billing-client"

/**
 * The one interactive piece of the billing page: a form whose submit asks
 * the server for a Stripe Checkout (lite) or Billing Portal (paid) URL and
 * navigates there. Rendered only for owners -- the routes enforce the same
 * rule server-side; this is display convenience, not the boundary.
 */
export function BillingActions({ locale, workspaceId, paid, allowCheckout = false }: { locale: PrototypeLocale; workspaceId: string; paid: boolean; allowCheckout?: boolean }) {
  const pc = copy[locale].workspaceBusiness.billing
  const [pending, setPending] = useState(false)
  const [portalRequired, setPortalRequired] = useState(false)

  async function navigate(portal: boolean) {
    setPending(true)
    const result = await createOwnerBillingLink(portal, workspaceId, locale)
    setPending(false)
    if (!result.ok) {
      if (result.error === "subscription_action_required") setPortalRequired(true)
      const message =
        result.error === "already_paid" ? pc.thisWorkspaceIsAlready
        : result.error === "no_subscription" ? pc.noSubscriptionYetSubscribe
        : result.error === "subscription_action_required" ? pc.subscriptionActionRequired
        : pc.thePaymentServiceIs
      toast.error(message)
      return
    }
    window.location.assign(result.url)
  }

  return (
    <form className="plan-actions" onSubmit={(event) => { event.preventDefault(); void navigate(paid) }}>
      <Button type="submit" disabled={pending}><CreditCard /> {paid ? pc.manageBilling : pc.subscribeViaStripe}</Button>
      {portalRequired && !paid && <Button type="button" variant="outline" disabled={pending} onClick={() => { void navigate(true) }}>{pc.manageBilling}</Button>}
      {paid && allowCheckout && <Button type="button" disabled={pending} onClick={() => { void navigate(false) }}>{pc.subscribeViaStripe}</Button>}
      <Button type="button" variant="outline" disabled>{pc.topUpPlanned}</Button>
    </form>
  )
}
