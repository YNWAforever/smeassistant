-- Conversation Studio durability (25 Dec 2026).
-- imported_note_count records how many leading notes one deterministic import
-- committed, so a retry can append additions without duplicating the prefix.
-- message_state reserves a pending assistant turn before generation; readers
-- only expose complete rows and finalization updates that same id idempotently.
ALTER TABLE public.studio_conversations
  ADD COLUMN IF NOT EXISTS imported_note_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.studio_messages
  ADD COLUMN IF NOT EXISTS message_state text NOT NULL DEFAULT 'complete';

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'studio_messages_message_state_check' AND conrelid = 'public.studio_messages'::regclass
  ) THEN
    ALTER TABLE public.studio_messages
      ADD CONSTRAINT studio_messages_message_state_check
      CHECK (message_state IN ('pending', 'complete'));
  END IF;
END
$constraint$;

-- One primary location per workspace. Existing duplicates keep the earliest
-- row; later primaries stay as ordinary locations so no shop is deleted.
UPDATE public.locations AS location
SET is_primary = false
WHERE location.is_primary
  AND location.id <> (
    SELECT kept.id
    FROM public.locations AS kept
    WHERE kept.workspace_id = location.workspace_id AND kept.is_primary
    ORDER BY kept.created_at, kept.id
    LIMIT 1
  );
CREATE UNIQUE INDEX IF NOT EXISTS locations_one_primary_idx
  ON public.locations (workspace_id)
  WHERE is_primary;
