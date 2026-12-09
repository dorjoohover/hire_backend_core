import { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerCustomOptions,
  SwaggerDocumentOptions,
  SwaggerModule,
} from '@nestjs/swagger';

const config = new DocumentBuilder()
  .setTitle('Hire Core')
  .setDescription('API.')
  .setVersion('1.0')
  .addBearerAuth(
    {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      name: 'Authorization',
      in: 'header',
    },
    'access-token',
  )
  // AI agent-аас дуудагдах endpoint-уудад (жиш: pdf-template/ai-export/:code)
  // зориулсан тогтмол API key (core/.env-ийн AI_AGENT_KEY, AiAgentGuard-аар
  // шалгагдана) — Swagger UI-ийн баруун дээд "Authorize" товч дор энэ
  // нэрээр (x-ai-agent-key) тусад нь орох талбар гарч ирнэ.
  .addApiKey(
    {
      type: 'apiKey',
      name: 'x-ai-agent-key',
      in: 'header',
    },
    'ai-agent-key',
  )
  .build();

const options: SwaggerDocumentOptions = {
  operationIdFactory: (_controllerKey: string, methodKey: string) => methodKey,
};

const customOptions: SwaggerCustomOptions = {
  swaggerOptions: {
    tagsSorter: 'alpha',
  },
  customSiteTitle: 'Swagger API',
};

export const setupSwagger = (app: INestApplication) => {
  const document = SwaggerModule.createDocument(app, config, options);
  SwaggerModule.setup('/docs', app, document, customOptions);

  // v1.5.0 №13: байгууллагуудад өгөх тусдаа баримт — зөвхөн /org-api/* замууд.
  const orgDoc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Hire — Байгууллагын API')
      .setDescription(
        'X-Api-Key толгойгоор (Hire-аас олгосон түлхүүр), бүртгэлтэй IP-ээс л дуудна. ' +
          'Хариу: { succeed, payload }. Минутад ORG_API_RATE_PER_MIN (анхдагч 120) хүсэлт. Дэлгэрэнгүй: docs/org-api.md',
      )
      .setVersion('1.0')
      .addApiKey({ type: 'apiKey', name: 'X-Api-Key', in: 'header' }, 'org-api-key')
      .build(),
    options,
  );
  orgDoc.paths = Object.fromEntries(Object.entries(orgDoc.paths).filter(([p]) => p.includes('/org-api/')));
  SwaggerModule.setup('/docs/org-api', app, orgDoc, { ...customOptions, customSiteTitle: 'Hire Org API' });
};
