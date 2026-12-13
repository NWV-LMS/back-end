#!/usr/bin/env node
/**
 * Apply pending Prisma migrations during a Vercel build.
 *
 * Why here and not in CI: a Vercel deployment is the only place that holds the
 * database URL of the environment being deployed. Preview deployments point at
 * a separate database whose URL is stored as a "sensitive" variable — the
 * Vercel API returns the literal string "sensitive" for it, so no external job
 * can migrate it. Running inside the build covers production and every preview
 * with the same rule.
 *
 * This used to bite for real: nothing ran `prisma migrate deploy` anywhere.
 * `build:vercel` does run it, but nothing ever calls that script, so a release
 * that needed a new column deployed green and 500'd at runtime.
 *
 * Guarded by VERCEL=1 so that a developer's `npm install` can never touch a
 * remote database — the local .env points at production.
 */
const { execFileSync } = require('node:child_process');

if (process.env.VERCEL !== '1') {
  process.exit(0);
}

if (!process.env.DATABASE_URL) {
  console.error(
    '[migrate] DATABASE_URL is not set for this environment; refusing to deploy without migrations.',
  );
  process.exit(1);
}

console.log('[migrate] applying pending Prisma migrations');
execFileSync('npx', ['prisma', 'migrate', 'deploy'], { stdio: 'inherit' });
