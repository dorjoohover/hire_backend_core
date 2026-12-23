import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import Redis from 'ioredis';

export type RateLimitOptions = {
  /** Redis түлхүүрийн бүлэг (`rl:<name>:<key>`). */
  name: string;
  limit: number;
  windowSec: number;
  /**
   * Юугаар тоолох вэ (email, code, API key…). IP БИШ: web/admin core-г сервер талаас
   * (docker сүлжээгээр) дууддаг тул IP нь бүх хэрэглэгчид web container-ийнх болно.
   * Хоосон утга буцаавал хязгаарлахгүй.
   */
  key: (req: any) => unknown;
};

const RATE_LIMIT_KEY = 'rateLimit';

let redis: Redis | null | undefined;
function client(): Redis | null {
  if (redis === undefined) {
    redis = process.env.REDIS_HOST
      ? new Redis({
          host: process.env.REDIS_HOST,
          port: Number(process.env.REDIS_PORT ?? 6379),
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          connectTimeout: 2000,
        })
      : null;
    redis?.on('error', () => undefined); // guard доор лог бичнэ
  }
  return redis;
}

/** Хугацааны цонхонд (fixed window) `limit`-ээс олон дуудвал 429. */
export const RateLimit = (options: RateLimitOptions) =>
  applyDecorators(
    SetMetadata(RATE_LIMIT_KEY, options),
    UseGuards(RateLimitGuard),
  );

/** Тоолуурыг нэмээд `limit` давсан эсэхийг буцаана. Redis-гүй үед null. */
export async function hit(
  name: string,
  id: string,
  limit: number,
  windowSec: number,
  r: Pick<Redis, 'multi'> | null = client(),
): Promise<boolean | null> {
  if (!r) return null;
  const k = `rl:${name}:${id}`;
  const res = await r.multi().incr(k).expire(k, windowSec, 'NX').exec();
  const n = Number(res?.[0]?.[1] ?? 0);
  return n > limit;
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private static lastWarn = 0;
  private readonly log = new Logger('RateLimit');

  constructor(private readonly reflector: Reflector) {
    client(); // холболтыг boot үед эхлүүлнэ — эс бөгөөс эхний хүсэлтүүд хязгааргүй өнгөрнө
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const o = this.reflector.get<RateLimitOptions>(
      RATE_LIMIT_KEY,
      context.getHandler(),
    );
    if (!o) return true;
    const id = String(o.key(context.switchToHttp().getRequest()) ?? '')
      .trim()
      .toLowerCase()
      .slice(0, 200);
    if (!id) return true;

    let over: boolean | null;
    try {
      const r = client();
      over =
        r && r.status === 'ready'
          ? await hit(o.name, id, o.limit, o.windowSec, r)
          : null;
    } catch (e: any) {
      over = null;
      if (Date.now() - RateLimitGuard.lastWarn > 60_000) {
        RateLimitGuard.lastWarn = Date.now();
        this.log.warn(`redis: ${e?.message ?? e} — хязгаарлалт алгасагдлаа`);
      }
    }
    // Redis унасан үед (null) нэвтрүүлнэ: хамгаалалтаас үйлчилгээ ажиллах нь чухал.
    if (over) {
      throw new HttpException(
        'Хэт олон оролдлого. Түр хүлээгээд дахин оролдоно уу.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
