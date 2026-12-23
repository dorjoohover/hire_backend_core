/**
 * AllExceptionsFilter-ийн статус: body-parser-ийн 413 / 400 нь 500 болохгүй.
 *   npx ts-node -P tsconfig.json -r tsconfig-paths/register test/http-status.spec-lite.ts
 */
import { strict as assert } from 'assert';
import { ForbiddenException } from '@nestjs/common';
import express from 'express';
import { AddressInfo } from 'net';
import { httpStatusOf } from '../src/common/all-exceptions.filter';

(async () => {
  assert.equal(httpStatusOf(new ForbiddenException()), 403);
  assert.equal(httpStatusOf(new Error('x')), 500);
  assert.equal(
    httpStatusOf(Object.assign(new Error('x'), { status: 502, expose: false })),
    500,
  );

  // Жинхэнэ body-parser-ийн алдааг барина
  const caught: unknown[] = [];
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  app.post('/', (_q, r) => r.send('ok'));
  app.use((e: unknown, _q, r, _n) => {
    caught.push(e);
    r.status(httpStatusOf(e)).end();
  });
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
  const post = (body: string) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  assert.equal(
    (await post(JSON.stringify({ a: 'x'.repeat(2000) }))).status,
    413,
  );
  assert.equal((await post('{bad')).status, 400);
  srv.close();
  assert.equal(caught.length, 2);
  console.log('✅ H1 413 хэт том бие, 400 буруу JSON, бусад алдаа 500');
  console.log('\n✅ БҮГД АМЖИЛТТАЙ');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
