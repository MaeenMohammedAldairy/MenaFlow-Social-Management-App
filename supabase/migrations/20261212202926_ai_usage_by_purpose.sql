-- Existing generations stay in the plan total, without guessing their purpose.
ALTER TABLE public.mena_workspace_subscription_usage
  ADD COLUMN ai_vision_grouping integer NOT NULL DEFAULT 0,
  ADD COLUMN ai_product_extraction integer NOT NULL DEFAULT 0,
  ADD COLUMN ai_auto_reply integer NOT NULL DEFAULT 0,
  ADD COLUMN ai_content integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT mena_workspace_subscription_usage_ai_breakdown_check CHECK (
    ai_vision_grouping >= 0 AND ai_product_extraction >= 0 AND ai_auto_reply >= 0 AND ai_content >= 0
    AND ai_vision_grouping + ai_product_extraction + ai_auto_reply + ai_content <= ai_generations
  );
