"use client"

import Link from "next/link"
import { useSearchParams } from "next/navigation"
import type { ComponentProps } from "react"
import { ActionCard } from "@/components/kinnso/action-card"
import type { PrototypeLocale } from "@/lib/copy"
import { resolveMarketParam, withMarket } from "@/lib/funnel/pricing"
import { useLandingMarket } from "./market-context"

function useMarketHref(href: string, locale: PrototypeLocale) {
  const params = useSearchParams()
  const { market } = useLandingMarket(resolveMarketParam(params.get("market"), locale))
  return withMarket(href, market)
}

export function MarketLink({ href, locale, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string; locale: PrototypeLocale }) {
  return <Link {...props} href={useMarketHref(href, locale)} />
}

export function MarketActionCard(props: ComponentProps<typeof ActionCard>) {
  return <ActionCard {...props} href={useMarketHref(props.href, props.locale)} />
}
