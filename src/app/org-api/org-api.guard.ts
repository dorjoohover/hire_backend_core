import {
  CallHandler,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NestInterceptor,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { map, Observable } from 'rxjs';
import { safeEqual } from 'src/auth/guards/internal/internal-key.guard';
import { hit } from 'src/auth/guards/rate-limit/rate-limit.guard';
import { Role } from 'src/auth/guards/role/role.enum';
import { OrgApiKeyEntity } from './org-api-key.entity';
import { ipAllowed, OrgApiScope, parseKey, SCOPE_KEY, sha256, stripFields } from './org-api.access';

const RATE_PER_MIN = () => Number(process.env.ORG_API_RATE_PER_MIN ?? 120);

/**
 * X-Api-Key (эсвэл Authorization: Bearer hk_…) → түлхүүр + IP allowlist + scope + хурдны хязгаар.
 * Амжилттай бол req.user = байгууллага (role 30, app 'org-api') — доорх service-үүд эзэмшлийг үүгээр шалгана.
 * Controller дээр @Public() (JWT алгасна) + @UseGuards(OrgApiKeyGuard).
 */
@Injectable()
export class OrgApiKeyGuard implements CanActivate {
  private readonly log = new Logger('OrgApi');
  constructor(
    private readonly ds: DataSource,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const auth = String(req.headers?.authorization ?? '');
    const parsed = parseKey(req.headers?.['x-api-key'] ?? (auth.startsWith('Bearer ') ? auth.slice(7) : ''));
    if (!parsed) throw new UnauthorizedException('X-Api-Key толгой шаардлагатай (hk_…).');

    const row = await this.ds
      .getRepository(OrgApiKeyEntity)
      .createQueryBuilder('k')
      .addSelect('k.keyHash')
      .where('k.prefix = :p AND k."revokedAt" IS NULL', { p: parsed.prefix })
      .getOne();
    if (!row || !safeEqual(sha256(parsed.key), row.keyHash)) throw new UnauthorizedException('API key буруу эсвэл цуцлагдсан.');

    if (!ipAllowed(req.ip, row.ips)) {
      throw new ForbiddenException(`Энэ IP (${req.ip}) зөвшөөрөгдөөгүй. Hire-д IP-ээ бүртгүүлнэ үү.`);
    }

    const scope = this.reflector.getAllAndOverride<OrgApiScope>(SCOPE_KEY, [context.getHandler(), context.getClass()]);
    if (scope && row.blockedScopes?.includes(scope)) {
      throw new ForbiddenException(`Энэ түлхүүрт "${scope}" эрх хаалттай.`);
    }

    // Redis байхгүй / унасан бол хязгаарлахгүй (fail-open) — API-г бүхэлд нь зогсоохгүй.
    const over = await hit('org-api', String(row.id), RATE_PER_MIN(), 60).catch(() => null);
    if (over) throw new HttpException(`Минутад ${RATE_PER_MIN()}-аас олон хүсэлт илгээх боломжгүй.`, HttpStatus.TOO_MANY_REQUESTS);

    const [org] = await this.ds.query(
      `SELECT id, email, role, "organizationName" FROM users WHERE id = $1`,
      [row.orgId],
    );
    if (!org || +org.role !== Role.organization) throw new ForbiddenException('Байгууллагын бүртгэл идэвхгүй байна.');

    req.user = { id: org.id, email: org.email, role: Role.organization, organizationName: org.organizationName, app: 'org-api', apiKey: row.prefix };
    req.orgApi = { keyId: row.id, blockedFields: row.blockedFields ?? [] };

    // Минутад нэгээс олон удаа бичихгүй.
    this.ds
      .query(`UPDATE org_api_keys SET "lastUsedAt" = now() WHERE id = $1 AND ("lastUsedAt" IS NULL OR "lastUsedAt" < now() - interval '1 minute')`, [row.id])
      .catch((e) => this.log.warn(`lastUsedAt: ${e?.message}`));
    return true;
  }
}

/** Түлхүүр дээр хаасан талбаруудыг хариунаас хасна (PostInterceptor-оос өмнө ажиллана). */
@Injectable()
export class OrgApiFieldsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const blocked: string[] = context.switchToHttp().getRequest()?.orgApi?.blockedFields ?? [];
    return next.handle().pipe(map((body) => stripFields(body, blocked)));
  }
}
