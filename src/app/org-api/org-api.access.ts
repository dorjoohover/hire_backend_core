import { createHash, randomBytes } from 'crypto';
import { BlockList, isIP } from 'net';
import { SetMetadata } from '@nestjs/common';

/** Endpoint бүрийн scope — түлхүүр дээр хааж болно (blockedScopes). */
export const ORG_API_SCOPES = {
  'account.read': 'Байгууллага, худалдан авалт, үлдэгдэл',
  'exams.read': 'Шалгалтын жагсаалт, төлөв',
  'results.read': 'Үр дүн (нэг болон бөөнөөр)',
  'reports.read': 'Тайлангийн PDF',
  'invites.write': 'Урилга илгээх (код үүсгэнэ, эрх зарцуулна)',
} as const;
export type OrgApiScope = keyof typeof ORG_API_SCOPES;

/** Хариунаас хасаж болох талбарууд (blockedFields) — ямар ч түвшинд байсан хасна. */
export const ORG_API_FIELDS = {
  email: 'И-мэйл',
  phone: 'Утас',
  firstname: 'Нэр',
  lastname: 'Овог',
  details: 'Үр дүнгийн задаргаа (ангилал тус бүр)',
  cause: 'Задаргааны тайлбар',
} as const;

/** v1.5.0: Hire Client-ийн үйлчилгээний түлхүүрт (CLIENT_API_KEY) зөвшөөрөх scope — зөвхөн уншилт.
 *  organizations.read (байгууллага хайх), report-configs.read (Studio-ийн картын тохиргоо) нь зөвхөн client-д,
 *  байгууллагад хамааралгүй (X-Org-Id-гүй); answers.read (асуулт тус бүрийн raw хариулт) зөвхөн client-д, X-Org-Id-тэй.
 *  ORG_API_SCOPES-д байхгүй тул байгууллагын түлхүүрт хаалттай. */
export const CLIENT_SCOPES = [
  'account.read',
  'results.read',
  'organizations.read',
  'report-configs.read',
  'answers.read',
] as const;
export const CLIENT_GLOBAL_SCOPES: readonly string[] = [
  'organizations.read',
  'report-configs.read',
];
export type ApiScopeName = OrgApiScope | (typeof CLIENT_SCOPES)[number];

export const SCOPE_KEY = 'orgApiScope';
export const ApiScope = (s: ApiScopeName) => SetMetadata(SCOPE_KEY, s);

export const sha256 = (s: string) =>
  createHash('sha256').update(s).digest('hex');

/** hk_<10 hex>_<43 base64url>. Буцаах: { key (нэг л удаа харуулна), prefix, keyHash }. */
export function newKey() {
  const prefix = randomBytes(5).toString('hex');
  const key = `hk_${prefix}_${randomBytes(32).toString('base64url')}`;
  return { key, prefix, keyHash: sha256(key) };
}

export function parseKey(raw: unknown): { key: string; prefix: string } | null {
  const m =
    typeof raw === 'string'
      ? /^hk_([0-9a-f]{10})_[A-Za-z0-9_-]{43}$/.exec(raw.trim())
      : null;
  return m ? { key: raw as string, prefix: m[1] } : null;
}

/** "1.2.3.4", "10.0.0.0/8", "2001:db8::/32" — буруу бол null. */
function parseCidr(
  entry: string,
): { addr: string; bits: number; type: 'ipv4' | 'ipv6' } | null {
  const [addr, bitsRaw] = String(entry).trim().split('/');
  const v = isIP(addr);
  if (!v) return null;
  const max = v === 4 ? 32 : 128;
  const bits = bitsRaw === undefined ? max : Number(bitsRaw);
  if (
    !Number.isInteger(bits) ||
    bits < 0 ||
    bits > max ||
    (bitsRaw !== undefined && !/^\d+$/.test(bitsRaw))
  )
    return null;
  return { addr, bits, type: v === 4 ? 'ipv4' : 'ipv6' };
}

export const invalidIps = (ips: unknown): string[] =>
  Array.isArray(ips)
    ? ips.filter((e) => !parseCidr(e)).map(String)
    : ['(жагсаалт биш)'];

export function ipAllowed(ip: string | undefined, ips: string[]): boolean {
  if (!ip || !ips?.length) return false;
  const clean = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  const type = isIP(clean) === 6 ? 'ipv6' : 'ipv4';
  const list = new BlockList();
  for (const e of ips) {
    const c = parseCidr(e);
    if (c) list.addSubnet(c.addr, c.bits, c.type);
  }
  return list.check(clean, type);
}

/** Хаасан талбаруудыг гүн хасна — зөвхөн массив / энгийн объект (Date, Buffer, stream, express Response-т хүрэхгүй). */
export function stripFields<T>(v: T, blocked: string[]): T {
  if (!blocked?.length || v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => stripFields(x, blocked)) as any;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return v;
  const out: any = {};
  for (const [k, x] of Object.entries(v))
    if (!blocked.includes(k)) out[k] = stripFields(x, blocked);
  return out;
}
