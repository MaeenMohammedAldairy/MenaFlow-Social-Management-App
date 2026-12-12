-- The worker fences the claimed job with the new post ID before inserting
-- the post in the same transaction. Require the post at commit instead.
ALTER TABLE public.mena_product_publication_jobs
  ALTER CONSTRAINT mena_product_publication_jobs_post_id_fkey
  DEFERRABLE INITIALLY DEFERRED;
