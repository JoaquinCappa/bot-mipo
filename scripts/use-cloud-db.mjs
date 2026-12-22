import fs from 'node:fs';
import dotenv from 'dotenv';

const cloud = dotenv.parse(fs.readFileSync('.env.cloud', 'utf8'));
const dbUrl = cloud.DATABASE_URL || cloud.POSTGRES_URL;

if (!dbUrl) {
  throw new Error('Missing DATABASE_URL in .env.cloud');
}

for (const file of ['.env', 'apps/server/.env']) {
  let txt = fs.readFileSync(file, 'utf8');
  txt = txt.replace(/^DATABASE_URL=.*$/m, `DATABASE_URL="${dbUrl}"`);
  fs.writeFileSync(file, txt, 'utf8');
}

console.log('✅ Local .env y apps/server/.env apuntados a Neon Cloud PostgreSQL.');
