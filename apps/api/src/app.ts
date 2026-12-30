import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import serveStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { sql } from 'drizzle-orm';
import Fastify, { type FastifyError } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { resolve } from 'node:path';
import type { Config } from './config';
import type { Database } from './db/client';
import { AppError, notFound } from './lib/errors';
import { describeError } from './lib/log';
import type { Mailer } from './lib/mailer';
import { accountRoutes } from './modules/accounts';
import { authRoutes } from './modules/auth';
import { assetRoutes } from './modules/assets';
import { billRoutes } from './modules/bills';
import { budgetRoutes } from './modules/budgets';
import { businessRoutes } from './modules/business';
import { calendarRoutes } from './modules/calendar';
import { categoryRoutes } from './modules/categories';
import { dashboardRoutes } from './modules/dashboard';
import { exchangeRateRoutes } from './modules/exchange-rates';
import { goalRoutes } from './modules/goals';
import { contactRoutes } from './modules/contacts';
import { investmentRoutes } from './modules/investments';
import { invoiceRoutes } from './modules/invoices';
import { loanRoutes } from './modules/loans';
import { netWorthRoutes } from './modules/net-worth';
import { notificationRoutes } from './modules/notifications';
import { transactionRoutes } from './modules/transactions';
import { transferRoutes } from './modules/transfers';
import { twoStepRoutes } from './modules/two-step';
import { userRoutes } from './modules/users';
import { categoryRuleRoutes } from './modules/category-rules';
import { insightRoutes } from './modules/insights';
import { reportRoutes } from './modules/reports';
import { workbookRoutes } from './modules/workbooks';
import { workspaceRoutes } from './modules/workspaces';
import { authPlugin } from './plugins/auth';
import { backgroundPlugin } from './plugins/background';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function buildApp(deps: { config: Config; db: Database; mailer: Mailer }) {
  const { config, db, mailer } = deps;
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      serializers: { err: describeError },
      ...(config.NODE_ENV === 'development' && {
        transport: { target: 'pino-pretty', options: { ignore: 'pid,hostname' } },
      }),
    },
    trustProxy: (_address, hop) => hop < config.TRUST_PROXY_HOPS,
    bodyLimit: 1_048_576,
    // Long enough for a 5 MB workbook on a slow connection.
    requestTimeout: 120_000,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('db', db);
  app.decorate('config', config);

  const send = (error: AppError) => ({
    error: {
      code: error.code,
      message: error.message,
      ...(error.fields && { fields: error.fields }),
    },
  });

  app.setErrorHandler((error: FastifyError | AppError, request, reply) => {
    if (error instanceof AppError) return reply.code(error.status).send(send(error));
    if (hasZodFastifySchemaValidationErrors(error)) {
      const fields: Record<string, string> = {};
      for (const issue of error.validation) {
        const name = issue.instancePath.split('/').filter(Boolean).join('.') || '_';
        fields[name] ??= issue.message ?? 'Invalid value';
      }
      return reply
        .code(422)
        .send(
          send(new AppError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', fields)),
        );
    }
    const status = (error as FastifyError).statusCode ?? 500;
    if (status === 429) {
      return reply
        .code(429)
        .send(
          send(
            new AppError(429, 'RATE_LIMITED', 'Too many requests. Wait a minute, then try again.'),
          ),
        );
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send(send(new AppError(status, 'BAD_REQUEST', error.message)));
    }
    request.log.error({ err: error }, 'Unhandled error');
    return reply
      .code(500)
      .send(
        send(new AppError(500, 'INTERNAL_ERROR', 'Something went wrong on our side. Try again.')),
      );
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // The formula engine is WebAssembly. This does not allow eval of JavaScript.
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        // Radix sets inline styles for positioning and scroll locking.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.APP_ORIGIN.startsWith('https://') ? [] : null,
      },
    },
    strictTransportSecurity: config.APP_ORIGIN.startsWith('https://'),
  });
  await app.register(cookie);
  await app.register(authPlugin);
  await app.register(backgroundPlugin(mailer));

  // CSRF: other sites cannot send this header without a CORS preflight, and the API never grants one.
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    const { origin } = request.headers;
    if (request.headers['x-finora-client'] !== 'web' || (origin && origin !== config.APP_ORIGIN)) {
      throw new AppError(403, 'CSRF_REJECTED', 'This request did not come from Finora.');
    }
  });

  if (config.NODE_ENV !== 'production') {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'Finora API',
          version: '0.1.0',
          description:
            'Sign in through the web app first: the docs share its session cookie. ' +
            'Requests that change data need the header `X-Finora-Client: web`.',
        },
      },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/api/docs', staticCSP: true });
  }

  await app.register(
    async (api) => {
      // Only the API is limited: loading pages, scripts and fonts must not use up the allowance.
      await api.register(rateLimit, { max: 300, timeWindow: '1 minute' });
      api.addHook('onSend', async (_request, reply) => {
        reply.header('cache-control', 'no-store');
      });
      api.get('/health', { schema: { hide: true } }, async () => ({ data: { status: 'ok' } }));
      api.get('/health/ready', { schema: { hide: true } }, async (request, reply) => {
        try {
          await db.execute(sql`select 1`);
          return { data: { status: 'ok' } };
        } catch (error) {
          request.log.error({ err: error }, 'Database is not reachable');
          return reply
            .code(503)
            .send(send(new AppError(503, 'NOT_READY', 'The database is not reachable.')));
        }
      });
      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(userRoutes, { prefix: '/users' });
      await api.register(twoStepRoutes, { prefix: '/users/me/two-step' });
      await api.register(workspaceRoutes, { prefix: '/workspaces' });
      const records = {
        accounts: accountRoutes,
        categories: categoryRoutes,
        transactions: transactionRoutes,
        transfers: transferRoutes,
        'exchange-rates': exchangeRateRoutes,
        dashboard: dashboardRoutes,
        budgets: budgetRoutes,
        goals: goalRoutes,
        bills: billRoutes,
        calendar: calendarRoutes,
        notifications: notificationRoutes,
        investments: investmentRoutes,
        assets: assetRoutes,
        loans: loanRoutes,
        'net-worth': netWorthRoutes,
        business: businessRoutes,
        contacts: contactRoutes,
        invoices: invoiceRoutes,
        insights: insightRoutes,
        'category-rules': categoryRuleRoutes,
        reports: reportRoutes,
        workbooks: workbookRoutes,
      };
      for (const [path, routes] of Object.entries(records)) {
        await api.register(routes, { prefix: `/workspaces/:workspaceId/${path}` });
      }
    },
    { prefix: '/api/v1' },
  );

  if (config.WEB_DIST) {
    await app.register(serveStatic, {
      root: resolve(config.WEB_DIST),
      // The build writes these. Answers of the API stay uncompressed: compressing secrets next to
      // text that others can influence lets them be guessed from its size.
      preCompressed: true,
      setHeaders: (reply, path) => {
        const hashed = /[\\/]assets[\\/]/.test(path);
        reply.header('cache-control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  app.setNotFoundHandler((request, reply) => {
    const isPage =
      config.WEB_DIST &&
      request.method === 'GET' &&
      !request.url.startsWith('/api/') &&
      request.headers.accept?.includes('text/html');
    if (isPage) return reply.sendFile('index.html');
    return reply.code(404).send(send(notFound()));
  });
  return app;
}
