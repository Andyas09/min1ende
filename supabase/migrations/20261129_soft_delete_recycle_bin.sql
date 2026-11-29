-- ==============================================================================
-- MIGRASI TONG SAMPAH / SOFT DELETE (RESTORE SOAL & ASSESSMENT)
-- Jalankan script ini di Supabase Dashboard -> SQL Editor -> New Query
-- ==============================================================================

ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE public.game_sessions ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_questions_deleted_at ON public.questions(deleted_at);
CREATE INDEX IF NOT EXISTS idx_game_sessions_deleted_at ON public.game_sessions(deleted_at);
