-- oxy:deploy-phase=post
-- A case whose draw was refused before refused draws were retried has nothing
-- left to ask for its jury again. Owe it one first draw now; the handler retries
-- from there. Post-rollout, so the image that runs it is the one that retries.
INSERT INTO "outbox_events" ("event_id", "organization_id", "application_id", "type", "payload", "status", "attempts", "available_at", "created_at", "updated_at")
SELECT 'evt_' || replace(gen_random_uuid()::text, '-', ''), c."organization_id", c."application_id", 'case.ready_for_review', jsonb_build_object('caseId', c."case_id"), 'pending', 0, now(), now(), now()
FROM "cases" c
WHERE c."decided_revision" < c."current_revision"
  AND NOT EXISTS (
    SELECT 1 FROM "assignments" a
    WHERE a."case_id" = c."case_id" AND a."case_revision" = c."current_revision"
  )
  AND EXISTS (
    SELECT 1 FROM "sortition_draws" d
    WHERE d."case_id" = c."case_id" AND d."case_revision" = c."current_revision"
      AND d."status" = 'refused' AND d."refusal_reason" <> 'legal_pool'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "outbox_events" o
    WHERE o."type" = 'case.ready_for_review' AND o."status" IN ('pending', 'dispatching')
      AND o."payload" ->> 'caseId' = c."case_id"
  );
