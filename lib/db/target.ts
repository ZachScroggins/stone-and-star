// Guard for scripts that write to a database. `.env.local` points at production;
// `.env.development.local` sets DB_TARGET=dev next to the dev branch's URL. A script
// writes only when DB_TARGET is "dev", or when the owner passes --production on
// purpose (after migrating production). No database host is named in the repo.

export function assertWritableDatabase(argv: readonly string[] = process.argv) {
  if (process.env.DB_TARGET === 'dev' || argv.includes('--production')) return;
  console.error(
    'Refusing to write: DB_TARGET is not "dev". Use --env-file=.env.development.local, or pass --production to write to the production database on purpose.'
  );
  process.exit(1);
}
