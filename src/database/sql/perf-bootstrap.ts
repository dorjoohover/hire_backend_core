// Idempotent performance bootstrap statements, run on every app startup
// (see ../database.module.ts). Each entry must be safe to re-run
// (IF NOT EXISTS) - they are executed individually so one failure doesn't
// block the others.

export const PERF_BOOTSTRAP_STATEMENTS: string[] = [
  // ===========================================================================
  // 1) Materialized view for the rarely-changing assessment structure
  //    (questionAnswer + questionAnswerMatrix + questionAnswerCategory).
  //    Avoids the repeated 3-4 table join that ran once per question
  //    (132 calls / ~6.4s cumulative in pg_stat_statements).
  // ===========================================================================
  `CREATE MATERIALIZED VIEW IF NOT EXISTS mv_question_answer_full AS
SELECT
  qa.id,
  qa.value,
  qa.point,
  qa."orderNumber",
  qa.file,
  qa.correct,
  qa.negative,
  qa.reverse,
  qa."questionId",
  qa."categoryId" AS "categoryId",
  cat.name AS "categoryName",
  cat.description AS "categoryDescription",
  cat."parentId" AS "categoryParentId",
  cat."assessmentId" AS "categoryAssessmentId",

  m.id AS "matrixId",
  m.value AS "matrixValue",
  m.point AS "matrixPoint",
  m."orderNumber" AS "matrixOrderNumber",
  m."categoryId" AS "matrixCategoryId",
  mcat.name AS "matrixCategoryName"

FROM "questionAnswer" qa
LEFT JOIN "questionAnswerCategory" cat ON cat.id = qa."categoryId"
LEFT JOIN "questionAnswerMatrix" m ON m."answerId" = qa.id
LEFT JOIN "questionAnswerCategory" mcat ON mcat.id = m."categoryId"`,

  // Required so REFRESH MATERIALIZED VIEW CONCURRENTLY works.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_qa_full_id_matrix
  ON mv_question_answer_full (id, "matrixId")`,

  `CREATE INDEX IF NOT EXISTS idx_mv_qa_full_question_id
  ON mv_question_answer_full ("questionId")`,

  // ===========================================================================
  // 2) Indexes for the session/transactional hot paths identified in
  //    pg_stat_statements (userAnswer, result, userService, exam).
  // ===========================================================================
  `CREATE INDEX IF NOT EXISTS idx_useranswer_exam_category
  ON "userAnswer" ("examId", "questionCategoryId")`,

  `CREATE INDEX IF NOT EXISTS idx_useranswer_code
  ON "userAnswer" ("code")`,

  `CREATE INDEX IF NOT EXISTS idx_useranswer_question
  ON "userAnswer" ("questionId")`,

  `CREATE INDEX IF NOT EXISTS idx_result_code
  ON "result" ("code")`,

  // Тайлан бодох/уншихад `result` нь `relations: ['details']`-ээр
  // resultDetail-тэй join хийдэг. FK багана дээр индекс байхгүй бол
  // тайлан бүрд seq scan болно.
  `CREATE INDEX IF NOT EXISTS idx_resultdetail_resultid
  ON "resultDetail" ("resultId")`,

  `CREATE INDEX IF NOT EXISTS idx_userservice_userid
  ON "userService" ("userId")`,

  `CREATE INDEX IF NOT EXISTS idx_exam_serviceid
  ON "exam" ("serviceId")`,

  `CREATE INDEX IF NOT EXISTS idx_exam_code
  ON "exam" ("code")`,

  // ===========================================================================
  // 3) Studio (PDF builder) template storage — pdf_template. `synchronize` is
  //    off, and this repo has no migration runner, so new tables are
  //    provisioned here the same way as the indexes above (idempotent,
  //    runs on every boot). See core/src/app/pdf-template/entities/pdf-template.entity.ts
  // ===========================================================================
  `CREATE TABLE IF NOT EXISTS pdf_template (
    id SERIAL PRIMARY KEY,
    name VARCHAR NOT NULL,
    key VARCHAR,
    "assessmentId" INTEGER,
    "assessmentTypeCode" VARCHAR,
    context VARCHAR,
    content JSONB,
    "internalView" BOOLEAN NOT NULL DEFAULT false,
    "fontFamily" VARCHAR,
    "fontSize" INTEGER,
    color VARCHAR,
    "logoPosition" VARCHAR DEFAULT 'start',
    pages JSONB NOT NULL DEFAULT '[]',
    "aiConfig" JSONB,
    "demoMode" BOOLEAN NOT NULL DEFAULT false,
    "demoData" JSONB,
    "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,

  `CREATE INDEX IF NOT EXISTS idx_pdf_template_assessment_type
  ON pdf_template ("assessmentTypeCode")`,

  // isActive: тухайн assessment дээр аль report generation-д ашиглагдахыг
  // тэмдэглэнэ (studio-ийн "Ашиглах" товч). Хүснэгт өмнө үүссэн байж болох тул
  // ADD COLUMN IF NOT EXISTS-аар аюулгүй нэмнэ.
  `ALTER TABLE pdf_template
   ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT false`,

  `CREATE INDEX IF NOT EXISTS idx_pdf_template_active
  ON pdf_template ("assessmentId", "isActive")`,

  // AI Data tab-ийн JSON input feature (hire_mn_mapping.docx-ийн mapping
  // schema-той тохирсон JSON) — зөвхөн Studio-ийн preview/token эх сурвалж.
  // ⚠ Доорх assessment_ai_data хүснэгт үүсснээс хойш ЭНЭ багана нь зөвхөн
  // in-memory (Zustand) кэш/backward-compat зорилготой — жинхэнэ хадгалалт
  // assessment_ai_data руу шилжсэн (assessmentId-аар түлхүүрлэгдсэн, template
  // бүрт биш).
  `ALTER TABLE pdf_template
   ADD COLUMN IF NOT EXISTS "aiJsonData" JSONB`,

  // AI Data tab-ийн JSON өгөгдлийг pdf_template-ээс ТУСДАА, assessment
  // бүрт ганцхан хадгална (олон template нэг assessment дээр байж болох тул
  // template тус бүрт давхардуулахгүйн тулд). Уншихдаа/бичихдээ
  // core/src/app/pdf-template/pdf-template.controller.ts-ийн
  // GET/PUT ai-data/:assessmentId ашиглана.
  `CREATE TABLE IF NOT EXISTS assessment_ai_data (
    id SERIAL PRIMARY KEY,
    "assessmentId" INTEGER NOT NULL UNIQUE,
    data JSONB,
    "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,

  `CREATE INDEX IF NOT EXISTS idx_assessment_ai_data_assessment
  ON assessment_ai_data ("assessmentId")`,

  // Studio-ийн "Хэрэглэгчийн variable" — тухайн assessment дээр хэрэглэгчийн
  // өөрөө нэрлэж үүсгэсэн key->утга map-ууд (жиш нь "characterDescription":
  // {d: "...", i: "...", ...}). Нэг assessment дээр ОЛОН variable (өөр
  // key нэртэй) байж болно тул UNIQUE(assessmentId, key), assessment_ai_data
  // шиг UNIQUE(assessmentId) биш. core/src/app/pdf-template/
  // pdf-template.controller.ts-ийн GET/PUT/DELETE variables/:assessmentId
  // [/:key] endpoint-ээр CRUD хийгдэнэ; hire_report/src/pdf/
  // dynamic-template.renderer.ts render үед exam.assessment.id-аар татаж
  // {{custom.<key>}} token болгон ашиглана.
  `CREATE TABLE IF NOT EXISTS assessment_variable (
    id SERIAL PRIMARY KEY,
    "assessmentId" INTEGER NOT NULL,
    key VARCHAR(100) NOT NULL,
    label VARCHAR(255),
    entries JSONB,
    "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("assessmentId", key)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_assessment_variable_assessment
  ON assessment_variable ("assessmentId")`,

  // Studio "Нөхцөлт хувьсагч" (оноо/хувиар текст сонгох) — kind='score' үед
  // rules JSONB-д нөхцлүүд хадгалагдана. Nullable тул агшин зуур.
  // ⚠ hire_report эдгээр баганыг SELECT хийдэг тул core-г ЭХЭЛЖ deploy хийнэ.
  `ALTER TABLE assessment_variable
   ADD COLUMN IF NOT EXISTS kind VARCHAR(20) DEFAULT 'map'`,

  `ALTER TABLE assessment_variable
   ADD COLUMN IF NOT EXISTS rules JSONB`,

  // Studio-оос admin эрхээр өгөх ТУРШИЛТЫН шалгалт — тайлан хадгалахгүй (createReport
  // дуудахгүй), Studio-д шууд PDF болгоод устгана. Тоонд оруулахгүйн тулд тэмдэглэгээ.
  `ALTER TABLE exam ADD COLUMN IF NOT EXISTS "isPreview" BOOLEAN NOT NULL DEFAULT false`,

  // Studio-ийн "Icon" сан — upload хийсэн icon-ууд (файл FileService-д, энд жагсаалт).
  `CREATE TABLE IF NOT EXISTS studio_icon (
    id SERIAL PRIMARY KEY,
    key VARCHAR(255) NOT NULL,
    name VARCHAR(255),
    "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,

  // "Тайлан уншаад гацдаг" гомдол: report_logs.status Postgres native enum
  // тул TS enum-д REPORT_STATUS.FAILED нэмсэн ч (src/base/constants.ts,
  // hire_report/src/base/constants.ts) DB-ийн enum type өөрөө шинэ утгыг
  // мэдэхгүй байвал hire_report-ийн worker "FAILED" гэж бичихийг оролдоход
  // "invalid input value for enum" алдаа шидэнэ. ADD VALUE IF NOT EXISTS
  // (Postgres 12+) — аюулгүй, олон удаа ажиллуулж болно.
  // ⚠️ Хэрэв enum type-ийн бодит нэр report_logs_status_enum биш бол энэ
  // мөр алдаатай (console.error) боловч бусад bootstrap statement-д
  // нөлөөлөхгүй — тухайн тохиолдолд \dT+ report_logs_status_enum-ээр
  // жинхэнэ нэрийг psql-ээр шалгаад засах хэрэгтэй.
  `ALTER TYPE report_logs_status_enum ADD VALUE IF NOT EXISTS 'FAILED'`,

  // ===========================================================================
  // 4) Тайлангийн monetization (paywall).
  //    Загвар: тест (assessment) БҮРЭЭР admin-аас тохируулна.
  //      • reportFreeViews = 0  → харах paywall УНТРААЛТТАЙ (хязгааргүй үнэгүй)
  //      • reportFreeViews = 1  → тайланг нэг л удаа үнэгүй харна, дараа нь төлбөртэй
  //      • reportPdfPaid = true → дэлгэц дээр харах үнэгүй ч PDF татахад төлбөртэй
  //      • reportPrice          → нэг удаа "нээх"-ийн үнэ (₮). 0 бол paywall идэвхгүй.
  //    Нэг удаа төлсний дараа тухайн exam code дээр ХЯЗГААРГҮЙ харах + PDF
  //    татах эрх нээгдэнэ (хоёр тохиргоо нэг худалдан авалтаар нээгдэнэ).
  // ===========================================================================
  `ALTER TABLE assessment
   ADD COLUMN IF NOT EXISTS "reportFreeViews" INTEGER NOT NULL DEFAULT 0`,

  `ALTER TABLE assessment
   ADD COLUMN IF NOT EXISTS "reportPdfPaid" BOOLEAN NOT NULL DEFAULT false`,

  `ALTER TABLE assessment
   ADD COLUMN IF NOT EXISTS "reportPrice" INTEGER NOT NULL DEFAULT 0`,

  // Тухайн тестийн тайланг хэдэн удаа үзсэн (үнэгүй харалтыг тоолоход).
  `ALTER TABLE exam
   ADD COLUMN IF NOT EXISTS "reportViewCount" INTEGER NOT NULL DEFAULT 0`,

  // Сүүлд үзсэн хугацаа — санамсаргүй refresh нэг "үнэгүй харалт"-ыг
  // хэд хэдэн удаа зарцуулахаас сэргийлэх 30 минутын цонхонд ашиглана.
  `ALTER TABLE exam
   ADD COLUMN IF NOT EXISTS "reportViewedAt" TIMESTAMP`,

  // Тайлан нээх эрхийн бүртгэл. Нэг exam code дээр PAID мөр байвал тухайн
  // тайланг хязгааргүй харах + PDF татах эрхтэй.
  `CREATE TABLE IF NOT EXISTS report_access (
    id SERIAL PRIMARY KEY,
    code VARCHAR NOT NULL,
    "userId" INTEGER,
    "assessmentId" INTEGER,
    status INTEGER NOT NULL DEFAULT 10,
    price INTEGER NOT NULL DEFAULT 0,
    "invoiceId" VARCHAR,
    "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP
  )`,

  `CREATE INDEX IF NOT EXISTS idx_report_access_code
  ON report_access ("code")`,

  `CREATE INDEX IF NOT EXISTS idx_report_access_code_status
  ON report_access ("code", "status")`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_report_access_invoice
  ON report_access ("invoiceId") WHERE "invoiceId" IS NOT NULL`,

  // ===========================================================================
  // 0.3(d) userService төлбөрийг QPay нэхэмжлэхтэй холбох.
  //   Өмнө нь callback / checkPayment нь ирсэн ямар ч төлөгдсөн payment-аар
  //   дурын userService-ийг SUCCESS болгодог байв. Одоо нэхэмжлэх үүсгэхэд
  //   invoice_id-г мөрөнд хадгалж, төлбөрийг зөвхөн тэр invoice-аар шалгана.
  //   Нэг invoice нэг л userService-д хамаарна (partial UNIQUE).
  // ===========================================================================
  `ALTER TABLE "userService"
   ADD COLUMN IF NOT EXISTS "qpayInvoiceId" VARCHAR`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_service_qpay_invoice
  ON "userService" ("qpayInvoiceId") WHERE "qpayInvoiceId" IS NOT NULL`,

  // ===========================================================================
  // §2(5) Нөхцөлт алгасах (branching) дүрмийн хүснэгт. `synchronize: false` тул
  //   энэ хүснэгт repo-д DDL-гүй байсан: шинэ / хоосон DB-д `questionRule` байхгүй
  //   бол шалгалт бүрийн `getQuestions` (findByTargetQuestionIds) унаж, тест
  //   эхлэхгүй байв. Prod-д аль хэдийн бий (үүсгэхгүй, IF NOT EXISTS).
  //   Багана нь entity (question.rule.entity.ts) / 2026-06-17 prod схемтэй ижил.
  // ===========================================================================
  `CREATE TABLE IF NOT EXISTS "questionRule" (
    id SERIAL PRIMARY KEY,
    "targetQuestionId" INTEGER NOT NULL,
    "dependsOnQuestionId" INTEGER NOT NULL,
    "dependsOnAnswerId" INTEGER,
    action VARCHAR NOT NULL DEFAULT 'skip',
    active BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP NOT NULL DEFAULT now()
  )`,
  // MATRIX нөхцөл (мөр + багана): dependsOnAnswerId = мөр, dependsOnMatrixId = нүд.
  `ALTER TABLE "questionRule" ADD COLUMN IF NOT EXISTS "dependsOnMatrixId" INTEGER`,
  // MATRIX алгасах асуултын зөвхөн нэг мөрийг (questionAnswer) хасах дүрэм.
  `ALTER TABLE "questionRule" ADD COLUMN IF NOT EXISTS "targetAnswerId" INTEGER`,

  // ===========================================================================
  // №14 ops үйлдлийн аудит (recalculate / regenerate / retry / PDF солих):
  //   хэн, хэзээ, ямар код дээр, ямар үр дүнтэй. GET /ops/log-оор уншина.
  // ===========================================================================
  `CREATE TABLE IF NOT EXISTS ops_action_log (
    id SERIAL PRIMARY KEY,
    "actorId" INTEGER,
    "actorEmail" VARCHAR,
    action VARCHAR NOT NULL,
    code VARCHAR,
    status VARCHAR NOT NULL DEFAULT 'ok',
    detail TEXT,
    ip VARCHAR,
    "createdAt" TIMESTAMP NOT NULL DEFAULT now()
  )`,

  `CREATE INDEX IF NOT EXISTS idx_ops_action_log_code
  ON ops_action_log ("code", "createdAt" DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_ops_action_log_actor
  ON ops_action_log ("actorId", "createdAt" DESC)`,

  // ===========================================================================
  // №13-A хэмжилт / тайлангийн замд дутсан индексүүд.
  //   • report_logs(code, createdAt): `getOne` (`WHERE id = $1 OR code = $1`),
  //     hire_report `getLatestByCode`, ops `latestLog` — өмнө нь `code`-д индекс
  //     байхгүй тул status polling бүр хүснэгт бүтнээр нь уншиж байв.
  //   • report_logs(status, updatedAt): гацсан тайлан хайх (`find-stuck-reports.sh`,
  //     Monitor).
  //   • exam(userEndDate): admin жагсаалтын огнооны шүүлт / эрэмбэ, Monitor.
  //   • error_logs(timestamp): Monitor-ын "сүүлийн N цагийн алдаа".
  //   Том хүснэгт (exam / error_logs хэдэн зуун мянган мөр давсан) дээр boot-д
  //   бүтээх нь бичилтийг түр түгжинэ — тэр үед deploy-оос ӨМНӨ гараар
  //   `CREATE INDEX CONCURRENTLY IF NOT EXISTS …` (docs/runbook A5) хийвэл boot-ын
  //   statement no-op болно.
  // ===========================================================================
  `CREATE INDEX IF NOT EXISTS idx_report_logs_code_created
  ON report_logs ("code", "createdAt" DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_report_logs_status_updated
  ON report_logs ("status", "updatedAt")`,

  `CREATE INDEX IF NOT EXISTS idx_exam_userenddate
  ON "exam" ("userEndDate")`,

  `CREATE INDEX IF NOT EXISTS idx_error_logs_timestamp
  ON error_logs ("timestamp")`,

  // Monitor funnel (`exam."createdAt" >= now() - range`) ба admin жагсаалтын эрэмбэ.
  `CREATE INDEX IF NOT EXISTS idx_exam_createdat
  ON "exam" ("createdAt")`,

  // №3: хэсгийн хугацааны серверийн эхлэл (дундаас үргэлжлүүлэхэд timer дахин эхлэхгүй).
  // Nullable, default-гүй → PG-д хүснэгт дахин бичихгүй, агшин зуур.
  `ALTER TABLE exam
   ADD COLUMN IF NOT EXISTS "categoryStartedAt" TIMESTAMPTZ`,

  `ALTER TABLE exam
   ADD COLUMN IF NOT EXISTS "categoryStartedFor" INTEGER`,

  // Бүлэг хооронд алгасахгүй шилжих: заавал асуултаа бөглөсөн бүлгүүд. Nullable → агшин зуур.
  `ALTER TABLE exam
   ADD COLUMN IF NOT EXISTS "completedCategories" INTEGER[]`,

  // №6: "дууссаны дараа үр дүн харуулах"-ыг service (QR) бүрд хадгална (null = assessment-ийн default).
  `ALTER TABLE "userService"
   ADD COLUMN IF NOT EXISTS "showResult" BOOLEAN`,

  // Хэрэглэгч рүү явах урилга / сануулгын мэйл, SMS драфт (admin "Мэйлийн загвар").
  `CREATE TABLE IF NOT EXISTS message_draft (
     id SERIAL PRIMARY KEY,
     name VARCHAR(120) NOT NULL,
     type VARCHAR(16) NOT NULL,
     subject VARCHAR(255),
     body TEXT NOT NULL,
     active BOOLEAN NOT NULL DEFAULT false,
     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
     "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  // Төрөл бүрт зөвхөн нэг идэвхтэй драфт.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_message_draft_active
   ON message_draft (type) WHERE active`,
  // И-мэйл драфтын товчны текст (null = "Тест өгөх"). Nullable → агшин зуур.
  `ALTER TABLE message_draft ADD COLUMN IF NOT EXISTS button VARCHAR(60)`,
  `ALTER TABLE message_draft ADD COLUMN IF NOT EXISTS logo VARCHAR(255)`,
  // Товлосон урилга / сануулга (минут тутам sendAt болсныг илгээнэ).
  `CREATE TABLE IF NOT EXISTS message_schedule (
     id SERIAL PRIMARY KEY,
     owner INT NOT NULL,
     role INT NOT NULL,
     service INT,
     kind VARCHAR(10) NOT NULL,
     payload JSONB NOT NULL,
     "sendAt" TIMESTAMPTZ NOT NULL,
     status VARCHAR(10) NOT NULL DEFAULT 'pending',
     result JSONB,
     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_message_schedule_due
   ON message_schedule ("sendAt") WHERE status = 'pending'`,
  `CREATE INDEX IF NOT EXISTS idx_message_schedule_owner
   ON message_schedule (owner, "sendAt" DESC)`,
  // Шалгалт дууссаны дараах feedback-ийг тест бүрд унтраах (PG11+: тогтмол default → дахин бичихгүй).
  `ALTER TABLE assessment
   ADD COLUMN IF NOT EXISTS "showFeedback" BOOLEAN NOT NULL DEFAULT true`,

  // NUMBER (90) / TIME (100) асуултын тохиргоо (min/max-аас бусад: бутархай, харуулах хэсэг,
  // нэгж). Nullable, default-гүй → агшин зуур. hire_report энэ баганыг уншдаггүй.
  `ALTER TABLE question
   ADD COLUMN IF NOT EXISTS settings JSONB`,

  // ── v1.3.0 тайлангийн pipeline (REPORT_PIPELINE=v2) ─────────────────────────────
  // core-ийн REPORT_STATUS-д PENDING бий; DB enum-д байхгүй бол v2 мөр бичихэд алдаа.
  `ALTER TYPE report_logs_status_enum ADD VALUE IF NOT EXISTS 'PENDING'`,
  // Үе шат бүрийн хугацаа (calc_ms, render_ms …) — monitor/report-timings. Nullable → агшин зуур.
  `ALTER TABLE report_logs ADD COLUMN IF NOT EXISTS timings JSONB`,
  // Sweep-ийн дахин оролдлогын тоо (PG11+: тогтмол default → хүснэгт дахин бичихгүй).
  `ALTER TABLE report_logs ADD COLUMN IF NOT EXISTS sweeps INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE report_logs ADD COLUMN IF NOT EXISTS pipeline VARCHAR(16)`,
  // Sweep / monitor: зөвхөн v2 мөрүүд (partial → жижиг).
  `CREATE INDEX IF NOT EXISTS idx_report_logs_v2_status_updated
  ON report_logs (status, "updatedAt") WHERE pipeline = 'v2'`,
  // Тайлан зурахад ашигласан өгөгдлийн сүүлийн snapshot (gzip JSON) — код бүрд нэг мөр.
  // hire_report calc service бичнэ (report-snapshot.service.ts).
  `CREATE TABLE IF NOT EXISTS report_snapshot (
     code VARCHAR(64) PRIMARY KEY,
     version INTEGER NOT NULL DEFAULT 1,
     data BYTEA NOT NULL,
     bytes INTEGER NOT NULL DEFAULT 0,
     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
     "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,

  // examDetail("examId") — `createManyIfAbsent`-ийн "аль хэдийн байгаа асуулт" шалгалт
  // (`SELECT "questionId" FROM "examDetail" WHERE "examId" = $1`) шалгалтын хуудас / хэсэг нээх
  // БҮРД ажилладаг. Индексгүй үед 1.2 сая мөрт хүснэгтийг бүтнээр нь уншдаг байв (prod-ийн хуулбар
  // дээр 59–66ms, bootstrap/bootstrap-next-ийн DB хугацааны ~90%; 2026-10-05 k6 + profile). Мөн
  // exam устгахад FK CASCADE-ийн хайлт. UNIQUE (examId, questionId) индекс (доорх ops SQL) аль хэдийн
  // байвал түүний эхний багана хангалттай тул ҮҮСГЭХГҮЙ. Том хүснэгтэд boot-д бүтээх нь examDetail-д
  // бичилтийг хэдэн секунд хүлээлгэнэ — deploy-оос ӨМНӨ гараар
  //   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_examdetail_examid ON "examDetail" ("examId");
  // хийвэл энэ statement no-op болно.
  `DO $$
   BEGIN
     IF NOT EXISTS (
       SELECT 1
       FROM pg_index i
       JOIN pg_class t ON t.oid = i.indrelid
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
       WHERE t.relname = 'examDetail' AND a.attname = 'examId' AND i.indisvalid
     ) THEN
       CREATE INDEX IF NOT EXISTS idx_examdetail_examid ON "examDetail" ("examId");
     END IF;
   END $$`,

  // ⚠️ examDetail-ийн UNIQUE (examId, questionId) энд БАЙХГҮЙ: prod-д давхардал аль хэдийн бий, том
  // хүснэгтэд ачаалах үед dedupe + index бүтээх нь бүх instance-ийн boot-ыг түгжинэ. Тусдаа, гараар
  // (`CREATE UNIQUE INDEX CONCURRENTLY`): ops/shared/examdetail-unique.sql.

  // ===========================================================================
  // 2026-10-06 Медиа (зураг, бичлэг) — R2 дээр зориулалт + төрлөөр (src/app/media).
  //   id = DB-д хадгалагддаг файлын утга (хуучин `${Date.now()}_нэр` хэвээр) → key = R2 түлхүүр.
  //   GET /file/:id нь эндээс түлхүүрийг олж CDN руу 302 (нийтийн) эсвэл 404 (хувийн).
  // ===========================================================================
  `CREATE TABLE IF NOT EXISTS media_object (
     id VARCHAR(255) PRIMARY KEY,
     key VARCHAR(600) NOT NULL,
     purpose VARCHAR(32) NOT NULL,
     kind VARCHAR(16) NOT NULL,
     visibility VARCHAR(8) NOT NULL DEFAULT 'public',
     mime VARCHAR(128),
     bytes BIGINT,
     status VARCHAR(16) NOT NULL DEFAULT 'ready',
     "examCode" VARCHAR(64),
     "ownerId" INTEGER,
     "migratedFrom" VARCHAR(16),
     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
     "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_media_object_purpose ON media_object (purpose, kind)`,
  `CREATE INDEX IF NOT EXISTS idx_media_object_exam ON media_object ("examCode") WHERE "examCode" IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_media_object_pending ON media_object ("createdAt") WHERE status = 'pending'`,

  // ── v1.5.0 email: Resend webhook (bounce / complaint / delivered) ────────────────
  `ALTER TABLE email_logs ADD COLUMN IF NOT EXISTS "providerId" VARCHAR(64)`,
  `CREATE INDEX IF NOT EXISTS idx_email_logs_provider ON email_logs ("providerId") WHERE "providerId" IS NOT NULL`,
  `ALTER TYPE email_logs_status_enum ADD VALUE IF NOT EXISTS '50'`,
  `ALTER TYPE email_logs_status_enum ADD VALUE IF NOT EXISTS '60'`,
  `ALTER TYPE email_logs_status_enum ADD VALUE IF NOT EXISTS '70'`,

  // ── v1.5.0 admin эрх + audit log ─────────────────────────────────────────────────
  // null = бүх эрх (хуучин зан төлөв) — auth/guards/role/permissions.ts
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB`,
  // №4: soft delete — TypeORM @DeleteDateColumn find/QueryBuilder-т автоматаар шүүнэ; raw SQL-д гараар.
  `ALTER TABLE exam ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ`,
  // №5: шинэ тестийн мэдэгдлээс татгалзсан хэрэглэгч; email_logs.type-д ANNOUNCE (60).
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS "notifyOptOut" BOOLEAN NOT NULL DEFAULT false`,
  // №7: тест нийлүүлэгчийн хянуулах урсгал (NULL = хуучин / admin-ий тест) ба орлогын хувь.
  `ALTER TABLE assessment ADD COLUMN IF NOT EXISTS "reviewStatus" VARCHAR(10)`,
  `ALTER TABLE assessment ADD COLUMN IF NOT EXISTS "reviewNote" TEXT`,
  `ALTER TABLE assessment ADD COLUMN IF NOT EXISTS "supplierShare" SMALLINT`,
  // Нийлүүлэгчийн орчноос (SUPPLIER_ENV) оруулсан тест: эх тестийн id ба мөр бүрийн id-ийн харгалзаа —
  // «Prod-д шинэчлэх» нь үүгээр prod-ын мөрийг олно (assessment-transfer.service.ts updateFromBundle).
  `ALTER TABLE assessment ADD COLUMN IF NOT EXISTS "sourceAssessmentId" INTEGER`,
  `CREATE TABLE IF NOT EXISTS assessment_transfer_map (
    "assessmentId" INTEGER NOT NULL REFERENCES assessment(id) ON DELETE CASCADE,
    kind VARCHAR(4) NOT NULL,
    src INTEGER NOT NULL,
    dst INTEGER NOT NULL,
    PRIMARY KEY ("assessmentId", kind, src)
  )`,
  // Нийлүүлэгчийн тооцоо: сарыг «хаахад» тест бүрийн борлуулалт, хувь, дүнг хадгална (хувь дараа өөрчлөгдсөн ч
  // хаасан сар өөрчлөгдөхгүй); нийлүүлэгчид шилжүүлсэн мөнгө (зарлага). Үлдэгдэл = хаасан сарын дүн − шилжүүлсэн.
  `CREATE TABLE IF NOT EXISTS supplier_month_close (
    "supplierId" INTEGER NOT NULL,
    month CHAR(7) NOT NULL,
    lines JSONB NOT NULL,
    revenue BIGINT NOT NULL,
    amount BIGINT NOT NULL,
    "closedBy" INTEGER,
    "closedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY ("supplierId", month)
  )`,
  `CREATE TABLE IF NOT EXISTS supplier_payout (
    id SERIAL PRIMARY KEY,
    "supplierId" INTEGER NOT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    "paidAt" DATE NOT NULL,
    note TEXT,
    "createdBy" INTEGER,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_supplier_payout_supplier ON supplier_payout ("supplierId", "paidAt")`,
  `ALTER TYPE email_logs_type_enum ADD VALUE IF NOT EXISTS '60'`,
  `ALTER TABLE "userService" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ`,
  `CREATE TABLE IF NOT EXISTS audit_log (
     id BIGSERIAL PRIMARY KEY,
     "userId" INTEGER,
     email VARCHAR(255),
     role INTEGER,
     method VARCHAR(8) NOT NULL,
     route VARCHAR(255) NOT NULL,
     path VARCHAR(500) NOT NULL,
     data JSONB,
     status INTEGER,
     error TEXT,
     ms INTEGER,
     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log ("createdAt" DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log ("userId", "createdAt" DESC)`,

  // ── v1.5.0 байгууллагын API (org-api) ───────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS org_api_keys (
     id SERIAL PRIMARY KEY,
     "orgId" INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name VARCHAR(100),
     prefix VARCHAR(16) NOT NULL UNIQUE,
     "keyHash" CHAR(64) NOT NULL,
     ips JSONB NOT NULL DEFAULT '[]',
     "blockedScopes" JSONB NOT NULL DEFAULT '[]',
     "blockedFields" JSONB NOT NULL DEFAULT '[]',
     "createdBy" INTEGER,
     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
     "lastUsedAt" TIMESTAMPTZ,
     "revokedAt" TIMESTAMPTZ
   )`,
  `CREATE INDEX IF NOT EXISTS idx_org_api_keys_org ON org_api_keys ("orgId")`,

  // Hire Client-ийн тест бүрийн карт (Studio «📊 Client тайлан») — src/app/pdf-template/client-report.ts
  `CREATE TABLE IF NOT EXISTS assessment_client_report (
    "assessmentId" INTEGER PRIMARY KEY,
    config JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  // Тест бүрийн статистикийн хэмжүүр (Studio «📈 Статистик») — src/app/exam/statistics.ts
  `CREATE TABLE IF NOT EXISTS assessment_statistics (
    "assessmentId" INTEGER PRIMARY KEY,
    config JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  // v1.4.1 Купон: байгууллага / хэрэглэгчид олгосон үнэгүй тестийн эрх (src/app/coupon).
  `CREATE TABLE IF NOT EXISTS coupon (
     id SERIAL PRIMARY KEY,
     owner INT NOT NULL,
     items JSONB NOT NULL,
     total INT,
     "expiresAt" TIMESTAMPTZ,
     active BOOLEAN NOT NULL DEFAULT true,
     "createdBy" INT NOT NULL,
     "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_coupon_owner ON coupon (owner)`,
  `ALTER TABLE "userService"
   ADD COLUMN IF NOT EXISTS "couponId" INTEGER`,
];
