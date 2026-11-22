-- Conversation Studio title width (local-note import, 2026-11-22).
--
-- The browser-local notes contract allows a 140-character thread title
-- (`CONVERSATION_LIMITS.titleLength` in lib/workspace/conversation-store.ts).
-- Migration 0021 bounded the persisted Studio title at 80 characters, so an
-- imported local title in that 81–140 range either had to be refused or lose
-- its tail. The owner's text is the source of truth, so the persisted bound
-- now matches the local contract; historical migration 0021 stays untouched so
-- the journal replays identically.
--
-- Forward-only and idempotent: dropping the constraint first also covers a
-- replay of a database that already has the widened check. The check keeps the
-- same constraint name, so the catalog keeps one constraint and every existing
-- row (<= 80 characters) remains valid.
ALTER TABLE public.studio_conversations
  DROP CONSTRAINT IF EXISTS studio_conversations_title_check;

ALTER TABLE public.studio_conversations
  ADD CONSTRAINT studio_conversations_title_check CHECK (char_length(title) <= 140);
