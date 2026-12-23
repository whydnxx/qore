// Prints a link for choosing a new password. Usage: bun apps/api/src/reset-password.ts person@example.com
import { passwordResetLink } from './auth.ts';
import { connect } from './db/pg.ts';

const email = process.argv[2]?.trim().toLowerCase(),
  url = process.env.DATABASE_URL;
if (!email || !url) {
  console.error('Usage: bun apps/api/src/reset-password.ts person@example.com, with DATABASE_URL set.');
  process.exit(1);
}
const db = connect(url, 1);
const link = await db.tx(async (sql) => {
  const [u] = await sql(`select id from users where email = $1`, [email]);
  return u && passwordResetLink(sql, (process.env.PUBLIC_URL ?? 'http://localhost:8080').replace(/\/$/, ''), u.id);
});
console.log(link ? `${link}\nIt works once, for an hour.` : 'No account has that email address.');
await db.close();
process.exit(link ? 0 : 1);
