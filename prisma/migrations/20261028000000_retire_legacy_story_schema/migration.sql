-- Retire only empty tables from the unused normalized story engine.
-- Populated legacy User/PasswordResetToken tables, Film*, and Supabase auth
-- remain untouched. Abort the whole transaction if any target contains data.
-- Keep earlier migrations intact so existing installations retain their history.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE SCHEMA IF NOT EXISTS omni_legacy;
REVOKE ALL ON SCHEMA omni_legacy FROM PUBLIC;
DO $retire$
DECLARE item text; populated boolean;
BEGIN
  FOREACH item IN ARRAY ARRAY['StoryProject','StoryDraft',
    'Character','Scene','Dialogue','Choice','StoryMemory','StoryMemoryEmbedding',
    'MediaAsset','VideoGenerationJob']
  LOOP
    IF to_regclass(format('public.%I', item)) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', item);
      IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='omni_legacy' AND c.relname=item) THEN
        RAISE EXCEPTION 'Archive target already exists for %', item;
      END IF;
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I LIMIT 1)', item) INTO populated;
      IF populated THEN
        RAISE EXCEPTION 'Refusing to archive populated legacy table %', item;
      END IF;
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA omni_legacy', item);
    END IF;
  END LOOP;
  FOREACH item IN ARRAY ARRAY['StoryMode','ProjectStatus','DraftStatus',
    'CharacterSource','ChoiceType','MediaType','MediaStatus','JobStatus']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname='public' AND t.typname=item) THEN
      EXECUTE format('ALTER TYPE public.%I SET SCHEMA omni_legacy', item);
    END IF;
  END LOOP;
END $retire$;
COMMIT;
