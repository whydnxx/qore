import { createApp } from './app.ts';
import { hashPassword } from './crypto.ts';
import { connect } from './db/pg.ts';
import { migrate } from './db/migrate.ts';
import { PEOPLE, seedSample } from './sample/seed.ts';

// Local development only: fills an empty database and gives everyone the same password.
const db = connect(process.env.DATABASE_URL!);
await migrate(db);
if ((await db.tx((sql) => sql(`select 1 from users limit 1`))).length) {
  console.error('This database already has accounts, so nothing was added.');
  process.exit(1);
}
await seedSample(
  await createApp({
    db,
    secret: 'x'.repeat(32),
    publicUrl: 'http://localhost:8080',
    fetch,
    secureCookies: false,
    allowSignup: true,
  }),
  db,
);
const password = 'sample-password',
  hash = await hashPassword(password);
await db.tx((sql) => sql(`update users set password_hash = $1`, [hash]));
console.log(
  `Sample data added. Sign in as ${PEOPLE.map(([n]) => `${n.split(' ')[0].toLowerCase()}@example.com`).join(', ')} with "${password}".`,
);
process.exit(0);
