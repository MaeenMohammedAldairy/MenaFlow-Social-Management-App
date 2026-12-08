-- Historical Supabase migration duplicated the inbox created by
-- 20261130000000_whatsapp_webhook_inbox.sql, including its grants and indexes.
-- Its original CREATE TABLE was not repeatable; preserve the recorded version
-- without re-creating the table on a fresh database.
SELECT 1;
