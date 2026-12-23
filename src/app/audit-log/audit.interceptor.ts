import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { catchError, Observable, tap, throwError } from 'rxjs';
import { PERM_KEY } from 'src/auth/guards/role/permissions';
import { Admins } from 'src/auth/guards/role/role.enum';
import { AuditLogEntity } from './audit-log.entity';

const SECRET =
  /^(password|oldPassword|newPassword|token|accessToken|refreshToken|secret|apiKey|forget|otp|sig)$/i;

/** Нууц талбарыг далдалж, хэмжээг хязгаарлана (лог хүснэгт хавдахгүй). */
export function redact(v: any, depth = 0): any {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string')
    return v.length > 300 ? `${v.slice(0, 300)}…(${v.length})` : v;
  if (typeof v !== 'object') return String(v);
  if (depth >= 3) return '[…]';
  if (Array.isArray(v)) {
    const head = v.slice(0, 20).map((x) => redact(x, depth + 1));
    return v.length > 20 ? [...head, `…+${v.length - 20}`] : head;
  }
  const out: Record<string, any> = {};
  for (const [k, x] of Object.entries(v).slice(0, 40))
    out[k] = SECRET.test(k) ? '***' : redact(x, depth + 1);
  return out;
}

/**
 * Юуг бичих вэ: admin / tester / super admin-ийн бүх өөрчлөлт (GET-ээс бусад) +
 * тайлан харсан (reports.view эрхтэй GET) + байгууллагын API-ийн бүх дуудлага. Урьдчилан харах (preview) POST-ууд нь
 * Studio-д товших бүрд дуудагддаг уншилт тул алгасна.
 */
export function shouldAudit(
  method: string,
  route: string,
  role: number | undefined,
  perm?: string,
  app?: string,
): boolean {
  if (app === 'org-api') return true; // байгууллагын API-ийн бүх дуудлага (ашиглалтын лог)
  if (method === 'DELETE' && role != null) return true; // №4: устгалыг хэн хийснийг (байгууллага ч) үлдээнэ
  if (!Admins.includes(+role as any)) return false;
  if (method === 'GET') return perm === 'reports.view';
  return !/preview/.test(route);
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly log = new Logger('Audit');
  constructor(
    private readonly reflector: Reflector,
    private readonly ds: DataSource,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const user = req.user;
    const route: string = req.route?.path ?? req.path ?? '';
    const perm = this.reflector.getAllAndOverride<string>(PERM_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!shouldAudit(req.method, route, user?.role, perm, user?.app))
      return next.handle();

    const started = Date.now();
    const write = (status: number, error?: string) =>
      this.ds
        .getRepository(AuditLogEntity)
        .insert({
          userId: user?.id ?? null,
          email: user?.email ?? null,
          role: user?.role ?? null,
          method: req.method,
          route: route.slice(0, 255),
          path: String(req.originalUrl ?? req.url ?? '').slice(0, 500),
          data: redact({
            key: user?.apiKey,
            ip: user?.apiKey ? req.ip : undefined,
            params: req.params,
            query: req.query,
            body: req.body,
          }),
          status,
          error: error?.slice(0, 1000) ?? null,
          ms: Date.now() - started,
        })
        .catch((e) =>
          this.log.warn(`audit бичиж чадсангүй: ${e?.message ?? e}`),
        );

    return next.handle().pipe(
      tap(
        () =>
          void write(context.switchToHttp().getResponse()?.statusCode ?? 200),
      ),
      catchError((e) => {
        void write(e?.getStatus?.() ?? 500, e?.message);
        return throwError(() => e);
      }),
    );
  }
}
