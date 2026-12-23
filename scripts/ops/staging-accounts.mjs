/** Staging is open to the internet, so after every deploy only the seed's demo teachers and students keep a known password.
 * deploy-staging.yml pipes this file into the staging app container. Administrators get this run's random password, which
 * only the browser tests that follow know; every other account gets one that nobody knows. */
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

const password = process.env.SMOKE_ADMIN_PASSWORD ?? '';
if (process.env.APP_ENV !== 'staging') throw new Error('this changes passwords and is for staging only');
if (!/^[0-9a-f]{32}$/.test(password)) throw new Error('SMOKE_ADMIN_PASSWORD must be this run\'s 32 random hex digits');
const demo = ['teacher1', 'teacher2', 'student1', 'student2', 'student3', 'student4', 'student5', 'student6'].map((name) => `${name}@finsim.edu.cn`);
const prisma = new PrismaClient({ log: [] });
const change = async (where, secret) => (await prisma.user.updateMany({ where, data: { passwordHash: await bcrypt.hash(secret, 12) } })).count;
try {
  const admins = await change({ role: 'admin' }, password);
  if (!admins) throw new Error('no administrator found on staging');
  const others = await change({ role: { not: 'admin' }, email: { notIn: demo } }, randomBytes(32).toString('hex'));
  console.log(`staging: ${admins} administrators use this run's password, ${others} other accounts are closed`);
} finally {
  await prisma.$disconnect();
}
