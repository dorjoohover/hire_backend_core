/**
 * v1.5.0 №12: CORE_ROLE=api үед BullMQ worker бүртгэгдэхгүй, бусад үед (all / worker / тохиргоогүй) бүртгэгдэнэ.
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/core-role.spec-lite.ts
 */
import { strict as assert } from 'assert';
import { workers } from '../src/base/core-role';

const run = (role: string | undefined) => {
  if (role === undefined) delete process.env.CORE_ROLE;
  else process.env.CORE_ROLE = role;
  return workers('P1', 'P2');
};
assert.deepEqual(run(undefined), ['P1', 'P2']);
assert.deepEqual(run('all'), ['P1', 'P2']);
assert.deepEqual(run('worker'), ['P1', 'P2']);
assert.deepEqual(run(' API '), []);
console.log('✅ R1 CORE_ROLE: api → worker-гүй, бусад → worker-тэй');
console.log('\n✅ БҮГД АМЖИЛТТАЙ');
