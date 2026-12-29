/**
 * AssessmentService.findOne — JSON-оос оруулсан / хувилсан тест (ангилалгүй, updatedUser хоосон)
 * admin-д нээгдэх ёстой (өмнө нь `res.category.id` дээр 500 → admin "Ерөнхий мэдээлэл" таб унадаг).
 *
 *   npx ts-node --transpile-only -P tsconfig.json -r tsconfig-paths/register test/assessment-findone.spec-lite.ts
 */
import { AssessmentController } from '../src/app/assessment/assessment.controller';
import { AssessmentService } from '../src/app/assessment/assessment.service';

let failed = 0;
const check = (name: string, actual: any, expected: any) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}  →  ${JSON.stringify(actual)}${ok ? '' : `  (хүлээсэн: ${JSON.stringify(expected)})`}`);
};

const users: Record<number, any> = { 7: { id: 7, firstname: 'Импорт' }, 8: { id: 8, firstname: 'Засагч' } };
const make = (row: any) => {
  const dao: any = { findOne: async () => row, countQuestionAssessment: async () => 3 };
  const categoryDao: any = { findOne: async (id: number) => ({ id, name: 'Ангилал ' + id }) };
  const userDao: any = { get: async (id: any) => (id == null ? { id: 1, firstname: 'ЭХНИЙ МӨР' } : users[id] ?? null) };
  return new AssessmentService(dao, null as any, null as any, categoryDao, null as any, userDao, null as any, null as any);
};
const base = { id: 135, name: 'Сорил', answerCategories: [], questionCategories: [{ id: 1 }] };

(async () => {
  const r1 = await make({ ...base, category: null, createdUser: 7, updatedUser: null }).findOne(135);
  check('F1 ангилалгүй, updatedUser хоосон → 200 (category null, updatedUser null)', [r1.data.name, r1.category, r1.user.createdUser?.id, r1.user.updatedUser], ['Сорил', null, 7, null]);
  const r2 = await make({ ...base, category: { id: 30 }, createdUser: 7, updatedUser: 8 }).findOne(135);
  check('F2 энгийн тест хэвээр', [r2.category, r2.user.createdUser.id, r2.user.updatedUser.id, r2.count], [{ id: 30, name: 'Ангилал 30' }, 7, 8, 3]);
  const r3 = await make({ ...base, category: { id: 30 }, createdUser: 7, updatedUser: 7 }).findOne(135);
  check('F3 ижил хэрэглэгч → нэг объект', r3.user.updatedUser === r3.user.createdUser, true);

  // findAll: зөвхөн жинхэнэ admin бүх тестийг (ONLY=40 орно) харна; байгууллага өөрийнхөө ONLY-г л.
  const seen: any[] = [];
  const listDao: any = {
    findAll: async (_pg: any, showAll: boolean) => (seen.push(showAll), { data: [{ id: 1 }], count: 1, total: 1 }),
    findOrg: async (owners: number[]) => owners.map((id) => ({ id: 100 + id, owner: { id } })),
  };
  const cache: any = { getOrSet: async () => [] };
  const usDao: any = { countByAssessmentBatch: async () => new Map() };
  const list = new AssessmentService(listDao, usDao, null as any, null as any, null as any, { findByIds: async () => [] } as any, null as any, cache);
  const asOrg = await list.findAll({} as any, { id: 9, role: 30 } as any);
  await list.findAll({} as any, { id: 5, role: 20 } as any);
  await list.findAll({} as any, { id: 1, role: 40 } as any);
  check('F4 findAll: client/байгууллага showAll=false, admin true; байгууллагын ONLY тест жагсаалтын эхэнд', [seen, asOrg.data.map((d: any) => d.data.id)], [[false, false, true], [109, 1]]);

  // GET /assessment/new нь @Public — хянагчийн тайлбарыг зөвхөн ажилтан, нийлүүлэгчид өгнө.
  const ctrl = new AssessmentController({ findNew: async () => ({ data: [{ id: 1, reviewStatus: 'rejected', reviewNote: 'нууц' }] }) } as any);
  const note = async (user: any) => (await ctrl.findNew('1', '10', undefined, undefined, undefined, undefined, undefined, 'createdAt', 'DESC', { user })).data[0].reviewNote;
  check('F5 findNew: нэвтрээгүй / хэрэглэгч / байгууллага → тайлбаргүй; admin, tester, нийлүүлэгч → харна',
    [await note(null), await note({ role: 20 }), await note({ role: 30 }), await note({ role: 40 }), await note({ role: 50 }), await note({ role: 60, id: 7 })],
    [null, null, null, 'нууц', 'нууц', 'нууц']);
  console.log(failed ? `\n❌ ${failed} унасан` : '\n✅ БҮГД АМЖИЛТТАЙ');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
