/**
 * SUPPLIER_ENV=1 — нийлүүлэгчийн орчин (prod серверийн `core-supplier`, тусдаа `hire_supplier` DB).
 * Энд нийлүүлэгч (role 60) тест зохиож, Studio ашиглана; admin хянаад bundle-ээр prod руу оруулна.
 * Prod-ын core-д ТАВИХГҮЙ: тэнд нийлүүлэгч зөвхөн самбар, орлогоо харна.
 */
export function isSupplierEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['1', 'true', 'yes', 'on'].includes(
    `${env.SUPPLIER_ENV ?? ''}`.trim().toLowerCase(),
  );
}
