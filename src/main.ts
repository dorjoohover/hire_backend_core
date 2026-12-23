// ⚠️ ЗААВАЛ ХАМГИЙН ЭХНИЙ IMPORT БАЙХ ЁСТОЙ.
// Доорх бүх import-ууд (эцэстээ auth/constants.ts, base/constants.ts гэх мэт)
// модулийн түвшинд `process.env`-ээс уншдаг тул `.env` үүнээс өмнө ачаалагдсан
// байх шаардлагатай. Дэлгэрэнгүйг `src/load-env.ts`-ээс үзнэ үү.
import './load-env';

import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { useContainer, ValidationError } from 'class-validator';
import { setupSwagger } from './config/swagger';
import { ErrorLogService } from './app/error-logs/error-log.service';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { LoggingInterceptor } from './base/logging.intercepter';
import { FileErrorLogService } from './base/error-log.service';
import { json, urlencoded } from 'express';
import { enforceSafeModeOrExit } from './utils/safe-mode';
async function bootstrap() {
  // SAFE_MODE=1 бөгөөд DB / Redis / REPORT local биш бол ЭНД зогсоно (Nest-ийн
  // модулиуд Redis-д холбогдохоос өмнө).
  enforceSafeModeOrExit();
  const app = await NestFactory.create(AppModule, {
    logger: ['log', 'error', 'warn', 'debug', 'verbose'],
  });
  // CORS_ORIGINS (таслалаар, жиш: https://hire.mn,https://admin.hire.mn) тавибал зөвхөн тэдгээр;
  // хоосон бол хуучин шиг '*' (chat widget зэрэг browser-оос шууд дуудагчдыг тодруулсны дараа тавина).
  const corsOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({ origin: corsOrigins.length ? corsOrigins : '*' });
  const http = app.getHttpAdapter().getInstance();
  http.disable('x-powered-by');
  // req.ip = жинхэнэ клиент (org-api IP allowlist). Traefik XFF-ийг өөрөө бичдэг → 1 hop;
  // Cloudflare proxy ON + Traefik trustedIPs бол 2. ops/shared/app-env-v1.5.0.md
  http.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));
  http.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.setGlobalPrefix('/api/v1');
  const errorLogService = app.get(ErrorLogService);
  const fileErrorLogService = app.get(FileErrorLogService);

  // app.useGlobalGuards(new JwtAuthGuard());

  // Тест / загвар шилжүүлэх JSON (зурагтай) том ирдэг — зөвхөн эдгээрт 100mb, бусад нь 10mb.
  // body-parser нэгэнт уншсан body-г дахин уншихгүй тул дарааллаар нь.
  app.use(
    ['/api/v1/assessment-transfer', '/api/v1/pdf-template/import'],
    json({ limit: '100mb' }),
  );
  app.use(
    json({
      limit: '10mb',
      // Webhook-ийн гарын үсэг түүхий body дээр шалгагдана (email.controller.ts).
      verify: (req: any, _res, buf) => {
        if (req.url?.includes('/webhook/')) req.rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '10mb' }));
  app.useGlobalPipes(
    new ValidationPipe({
      exceptionFactory: (validationErrors: ValidationError[] = []) => {
        const message = Object.values(
          validationErrors[0].constraints || '',
        ).join(', ');
        return new BadRequestException(message);
      },
    }),
  );
  const httpAdapterHost = app.get(HttpAdapterHost);
  app.useGlobalFilters(
    new AllExceptionsFilter(
      httpAdapterHost,
      errorLogService,
      fileErrorLogService,
    ),
  );
  setupSwagger(app);
  useContainer(app.select(AppModule), { fallbackOnErrors: true });
  process.on('uncaughtException', async (error) => {
    console.error('Uncaught Exception:', error);
    await errorLogService.logError(
      error,
      error.message ?? 'uncaughtException',
      501,
    );
  });

  process.on('unhandledRejection', async (reason) => {
    console.error('Unhandled Rejection:', reason);
    await errorLogService.logError(
      reason as Error,
      (reason as Error).message ?? 'unhandledRejection',
      500,
    );
  });
  app.useGlobalInterceptors(new LoggingInterceptor());
  const port = process.env.CORE_PORT || 5000;
  // const port = 5051
  console.log(port)
  await app.listen(port, '0.0.0.0');

}
bootstrap();
