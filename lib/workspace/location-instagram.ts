import { normalizeInstagramHandle } from "@/lib/scanner/ig-search/handle";

export type CurrentInstagram =
  | { state: "confirmed"; handle: string; revision: number }
  | { state: "cleared" | "never_supplied"; handle: null; revision: number };

export type LocationInstagram = CurrentInstagram | { state: "conflict"; handle: null; revision: number };

export class ScanInputConflict extends Error {
  constructor() {
    super("scan_input_conflict");
  }
}

export interface LocationInstagramRow {
  is_primary: boolean;
  location_handle: string | null;
  workspace_handle: string | null;
  revision: number | null;
  recorded_handle: string | null;
  recorded_in_scope: boolean | null;
}

export function locationInstagram(row: LocationInstagramRow): LocationInstagram {
  const revision = row.revision ?? 0;
  const handle = row.location_handle === null ? null : normalizeInstagramHandle(row.location_handle);
  const conflict = { state: "conflict", handle: null, revision } as const;
  if (row.location_handle !== null && !handle) return conflict;
  if (row.revision !== null && (!row.recorded_in_scope || revision < 1 || row.recorded_handle !== handle)) return conflict;
  if (row.is_primary && (revision > 0 || row.workspace_handle !== null)) {
    const primary = row.workspace_handle === null ? null : normalizeInstagramHandle(row.workspace_handle);
    if ((row.workspace_handle !== null && !primary) || primary !== handle) return conflict;
  }
  if (handle) return { state: "confirmed", handle, revision };
  return { state: revision ? "cleared" : "never_supplied", handle: null, revision };
}
