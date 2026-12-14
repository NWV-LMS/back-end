-- Track the last successful login so the teacher list can show "5 minutes ago".
-- Nullable: existing accounts have never been recorded and must stay valid.
ALTER TABLE "User" ADD COLUMN "last_login_at" TIMESTAMP(3);
