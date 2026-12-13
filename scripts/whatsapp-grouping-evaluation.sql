-- Read-only, direct-edge benchmark. Set workspace_id to ONE authorized workspace.
-- Save the review output privately. Inspect the original image(s) and ad, blind
-- to rule, confidence and predictions. Put (case_key, true/false) in labels
-- only after manual review. Resolve ambiguous cases independently, never
-- guess. Paste the original sample_key in expected; any drift blocks metrics.
-- No published metrics until every sampled case is labeled. The estimate is
-- for this population (not album closure, aliases, distant or expired media).
WITH settings(workspace_id, per_stratum) AS (VALUES (NULL::text, 500)),
expected(sample_key) AS (VALUES (NULL::text)),
labels(case_key, same_offer) AS (
  VALUES (NULL::text, NULL::boolean) -- , ('case key from report', true)
),
pairs AS (
  SELECT md5(jsonb_build_array(a.workspace_id, a.id, b.id)::text) AS case_key, a.group_id, a.id AS ad,
    b.id AS photo, s.per_stratum,
    md5(jsonb_build_array(a.text_body,b.caption,b.text_body,a.sender_id,
      a.message_timestamp at time zone 'UTC', b.message_timestamp at time zone 'UTC',
      a.instance_name, a.group_id, b.media_group_id, pictures.content)::text) AS evidence_key,
    EXISTS (
      SELECT FROM mena_whatsapp_content_associations e
      WHERE e.workspace_id = a.workspace_id AND e.instance_name = a.instance_name
        AND e.group_id = a.group_id AND e.decision = 'accepted'
        AND e.decided_by IN ('whatsapp-auto-association','whatsapp-vision-match')
        AND ((e.left_message_id = a.id AND e.right_message_id = b.id)
          OR (e.left_message_id = b.id AND e.right_message_id = a.id))
    ) AS predicted
  FROM settings s JOIN mena_whatsapp_messages a ON a.workspace_id = s.workspace_id
  JOIN mena_whatsapp_messages b ON a.workspace_id = b.workspace_id
    AND a.instance_name = b.instance_name AND a.group_id = b.group_id
    AND a.sender_id = b.sender_id AND a.id <> b.id
    AND b.message_timestamp BETWEEN a.message_timestamp - interval '10 minutes'
                               AND a.message_timestamp + interval '10 minutes'
  JOIN LATERAL (
    SELECT string_agg(coalesce(m.sha256,m.id),':' ORDER BY m.media_index,m.id) AS content
    FROM mena_whatsapp_message_media m WHERE m.message_id=b.id AND m.workspace_id=b.workspace_id
      AND m.download_status='stored' AND m.media_type='image'
  ) pictures ON pictures.content IS NOT NULL
  WHERE length(a.text_body) > 20 AND NOT a.media_available AND b.media_available
    AND a.message_status = 'received' AND b.message_status = 'received'
), ranked AS (
  SELECT *, row_number() OVER (PARTITION BY predicted ORDER BY case_key) AS ordinal,
    count(*) OVER (PARTITION BY predicted) AS population FROM pairs
), sample AS (
  SELECT r.*, population::numeric / least(population,per_stratum) AS weight,
    (SELECT CASE WHEN count(*)=1 THEN bool_and(same_offer) END
      FROM labels l WHERE l.case_key=r.case_key) AS truth
  FROM ranked r WHERE ordinal <= per_stratum
), counts AS (
  SELECT md5(string_agg(jsonb_build_array(case_key,evidence_key,predicted,population)::text,
      ',' ORDER BY case_key)) AS sample_key,
    count(*) AS n, count(truth) AS reviewed,
    coalesce(sum(weight) FILTER (WHERE predicted AND truth),0) AS tp,
    sum(weight) FILTER (WHERE predicted) AS positives,
    sum(weight) FILTER (WHERE truth) AS actual FROM sample
), validation AS (
  SELECT counts.*, coalesce(counts.sample_key=expected.sample_key AND reviewed=n AND n>=500
    AND n=(SELECT count(*) FROM labels WHERE case_key IS NOT NULL),false) AS ready
  FROM counts CROSS JOIN expected
)
SELECT sample_key,case_key,group_id,ad,photo,truth,reviewed,n,ready,
  CASE WHEN ready THEN round(tp/nullif(positives,0),4) END AS estimated_precision,
  CASE WHEN ready THEN round(tp/nullif(actual,0),4) END AS estimated_recall,
  CASE WHEN ready THEN round(2*tp/nullif(positives+actual,0),4) END AS estimated_f1
FROM sample CROSS JOIN validation ORDER BY md5('blind:' || case_key);
