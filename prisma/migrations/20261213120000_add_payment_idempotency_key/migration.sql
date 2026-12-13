-- Payment idempotency.
--
-- A client that retries a POST after a timeout (or a double-click) previously
-- recorded a second payment row, which inflated amount_paid and revenue. With
-- an Idempotency-Key header and this unique index the second request resolves
-- to the payment the first one created.
--
-- Nullable on purpose: existing rows and callers that send no header have no
-- key, and Postgres permits any number of NULLs in a unique index.

ALTER TABLE "Payment" ADD COLUMN "idempotency_key" VARCHAR(255);

CREATE UNIQUE INDEX "Payment_organization_id_idempotency_key_key"
    ON "Payment"("organization_id", "idempotency_key");
