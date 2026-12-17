// Explicit opt-in for a developer's isolated loopback database only.
export function localRegistrationEnabled(): boolean {
  if (
    process.env.NODE_ENV !== 'development' ||
    process.env.VERCEL ||
    process.env.LOCAL_TEST_REGISTRATION !== 'true'
  )
    return false;
  try {
    const db = new URL(process.env.DATABASE_URL ?? '');
    return (
      ['postgres:', 'postgresql:'].includes(db.protocol) &&
      ['localhost', '127.0.0.1'].includes(db.hostname) &&
      db.pathname === '/bilim_dev' &&
      !db.search
    );
  } catch {
    return false;
  }
}
