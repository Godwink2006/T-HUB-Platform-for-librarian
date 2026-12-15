-- Run once in Supabase SQL Editor to enable librarian page realtime events.
-- This is idempotent: tables already in supabase_realtime are left in place.
DO $setup$
DECLARE
  target_table text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication
    WHERE pubname = 'supabase_realtime'
  ) THEN
    RAISE EXCEPTION 'The supabase_realtime publication does not exist in this project.';
  END IF;

  FOREACH target_table IN ARRAY ARRAY[
    'profiles',
    'books',
    'book_borrowings',
    'announcements',
    'notifications'
  ] LOOP
    IF to_regclass(format('public.%I', target_table)) IS NULL THEN
      RAISE NOTICE 'Skipping missing table public.%', target_table;
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = target_table
    ) THEN
      EXECUTE format(
        'ALTER PUBLICATION supabase_realtime ADD TABLE public.%I',
        target_table
      );
    END IF;
  END LOOP;
END
$setup$;
