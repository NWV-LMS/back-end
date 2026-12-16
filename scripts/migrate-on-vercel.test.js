const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const script = readFileSync(require.resolve('./migrate-on-vercel'), 'utf8');
const sha = 'a'.repeat(40);
const preview = {
  VERCEL: '1',
  VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: 'develop',
  VERCEL_GIT_COMMIT_SHA: sha,
  PREVIEW_NO_MIGRATIONS_SHA: sha,
};

// The script can only see fake environment values and an inert subprocess.
function run(env) {
  const calls = [];
  const exit = new Error('exit');
  let status = 0;
  try {
    vm.runInNewContext(script, {
      process: { env, exit(code) { status = code; throw exit; } },
      require: () => ({ execFileSync: (cmd, args) => calls.push([cmd, ...args]) }),
    });
  } catch (error) {
    if (error !== exit) throw error;
  }
  return { status, calls };
}

test('only a pinned develop preview can skip without database configuration', () => {
  assert.deepEqual(run(preview), { status: 0, calls: [] });
  for (const override of [
    { VERCEL_ENV: 'production' },
    { VERCEL_GIT_COMMIT_REF: 'master' },
    { VERCEL_GIT_COMMIT_SHA: 'b'.repeat(40) },
    { VERCEL_GIT_COMMIT_SHA: 'short', PREVIEW_NO_MIGRATIONS_SHA: 'short' },
  ]) {
    assert.deepEqual(run({ ...preview, ...override }), { status: 1, calls: [] });
  }
});

test('ordinary builds preserve pre-existing migration behavior', () => {
  assert.deepEqual(run({}), { status: 0, calls: [] });
  assert.deepEqual(run({ VERCEL: '1' }), { status: 1, calls: [] });
  assert.deepEqual(run({ VERCEL: '1', DATABASE_URL: 'fixture' }), {
    status: 0, calls: [['npx', 'prisma', 'migrate', 'deploy']],
  });
});
