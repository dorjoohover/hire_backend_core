import { SetMetadata } from '@nestjs/common';

/**
 * v1.5.0: admin (40) / tester (50)-ийн нарийн эрх. super_admin (10) бүх эрхтэй.
 * users.permissions = null → хуучин шиг бүх эрх (deploy-д хэн ч түгжигдэхгүй); super admin
 * Admin хуудаснаас жагсаалт өгвөл зөвхөн тэр эрхүүд. Байгууллага / хэрэглэгчид хамаарахгүй.
 * Нэрсийг admin/components/Menu.js, Admins.js-д ч ашигладаг — өөрчилбөл тэнд ч.
 */
export const PERMISSIONS = {
  'reports.view': 'Үр дүн, тайлан харах / татах',
  'tests.edit': 'Тест, асуулт, томьёо, PDF загвар засах',
  'users.manage': 'Хэрэглэгч, байгууллага харах / засах',
  'payments.manage': 'Төлбөр, цэнэглэлт, и-баримт',
  'messages.manage': 'И-мэйл лог, мэйлийн загвар, SMS',
  'content.manage': 'Блог, санал хүсэлт',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_KEYS = Object.keys(PERMISSIONS) as Permission[];

export const PERM_KEY = 'permission';
/** Route-д шаардах эрх (admin / tester-т л үйлчилнэ). Controller дээр тавьж болно. */
export const Perm = (p: Permission) => SetMetadata(PERM_KEY, p);

/** null / undefined = хуучин шиг бүх эрх. */
export function hasPermission(
  user: { role?: number; permissions?: string[] | null } | undefined,
  perm: Permission | undefined,
  adminRoles: number[],
): boolean {
  if (!perm || !user || !adminRoles.includes(+user.role)) return true;
  return !Array.isArray(user.permissions) || user.permissions.includes(perm);
}
