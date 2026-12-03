ALTER TABLE ai_calls ADD COLUMN simulated boolean;
--> statement-breakpoint
ALTER TABLE budget_ledger ADD COLUMN simulated boolean;
--> statement-breakpoint
-- Legacy calls lack a credential ID. Only backfill if all possible current
-- credentials for the recorded provider belong to the known stub endpoint.
WITH candidates AS (
  SELECT organization_id, company_id, provider_type, created_at,
    coalesce(provider_type = 'openai' AND rtrim(base_url, '/') IN ('http://127.0.0.1:4599/v1', 'http://localhost:4599/v1'), false) AS simulated
  FROM provider_credentials
)
UPDATE ai_calls AS call
SET simulated = true
WHERE call.provider = 'openai'
  AND call.model IN ('steward-local-1', 'gpt-5', 'gpt-5-nano', 'text-embedding-3-small')
  AND (
    SELECT bool_and(credential.simulated)
    FROM candidates AS credential
    WHERE credential.organization_id = call.organization_id
      AND (credential.company_id IS NULL OR credential.company_id = call.company_id)
      AND credential.provider_type = call.provider
      AND credential.created_at <= call.created_at
  );
--> statement-breakpoint
UPDATE budget_ledger AS entry
SET simulated = true
WHERE entry.category = 'ai' AND entry.kind IN ('charge', 'settle') AND entry.ref_type = 'ai_call'
  AND (
    SELECT bool_and(call.simulated IS TRUE)
    FROM ai_calls AS call
    WHERE call.run_id = entry.ref_id
      AND call.organization_id = entry.organization_id
      AND call.company_id = entry.company_id
  );
