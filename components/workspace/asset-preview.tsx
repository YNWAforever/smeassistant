"use client";

import { useEffect, useRef, useState } from "react";

import { copy, type PrototypeLocale } from "@/lib/copy";
import { fetchJsonWithinDeadline } from "@/lib/scanner/bounded-request";
import type { AssetItem } from "@/lib/workspace/assets";

function ImagePreview({ initialUrl, alt, endpoint, reloadLabel, loadingLabel }: {
  initialUrl: string | null;
  alt: string;
  endpoint: string;
  reloadLabel: string;
  loadingLabel: string;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const attempted = useRef(false);
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => () => activeRequest.current?.abort(), []);

  async function renew() {
    if (activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    attempted.current = true;
    setUrl(null);
    setLoading(true);
    try {
      const { response, data } = await fetchJsonWithinDeadline(endpoint, {
        cache: "no-store",
        signal: controller.signal,
      }, 10_000);
      if (response.ok && typeof data.url === "string" && data.url) setUrl(data.url);
    } catch {
      // Leave the retry button available after a failed renewal.
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  if (url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- Short-lived private URLs go straight to Blob.
      <img src={url} alt={alt} loading="lazy" onError={() => {
        if (attempted.current) setUrl(null);
        else void renew();
      }} />
    );
  }
  return <button type="button" disabled={loading} onClick={() => void renew()}>{loading ? loadingLabel : reloadLabel}</button>;
}

export function AssetPreview({ asset, workspaceId, locale }: {
  asset: Pick<AssetItem, "id" | "kind" | "storage_path" | "filename" | "alt_text" | "signedUrl">;
  workspaceId: string;
  locale: PrototypeLocale;
}) {
  const labels = copy[locale].workspaceBusiness.assets;
  const endpoint = `/api/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(asset.id)}/preview`;
  if (asset.kind === "document" || asset.storage_path.toLowerCase().endsWith(".pdf")) {
    return <a href={`${endpoint}?open=1`} target="_blank" rel="noreferrer">{labels.openDocument}</a>;
  }
  return <ImagePreview
    key={JSON.stringify([endpoint, asset.signedUrl])}
    initialUrl={asset.signedUrl}
    alt={asset.alt_text ?? asset.filename}
    endpoint={endpoint}
    reloadLabel={labels.reloadPreview}
    loadingLabel={labels.loadingPreview}
  />;
}
