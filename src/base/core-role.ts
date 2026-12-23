/**
 * v1.5.0 №12: core-ийн үүрэг — `CORE_ROLE` = all (default, хуучин зан төлөв) | api | worker.
 * api: BullMQ worker (email, товлосон илгээлт, тайлангийн sweep) АСААХГҮЙ — HTTP replica-уудыг чөлөөтэй
 * олшруулна. worker: worker-ууд ажиллана (HTTP асна, гэхдээ Traefik руу холбохгүй). Queue-д job нэмэх нь
 * бүх role-д ажиллана.
 */
export const coreRole = () =>
  (process.env.CORE_ROLE || 'all').trim().toLowerCase();

/** Worker provider-уудыг зөвхөн api биш үед бүртгэнэ. */
export const workers = <T>(...providers: T[]): T[] =>
  coreRole() === 'api' ? [] : providers;
