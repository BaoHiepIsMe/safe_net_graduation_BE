import type { INestApplication } from '@nestjs/common';
import helmet from 'helmet';

/**
 * Security response headers (HSTS, nosniff, frame-ancestors, referrer
 * policy) and no `X-Powered-By`. The API only returns JSON, so no content
 * security policy; Swagger UI needs its inline scripts.
 */
export function applySecurityHeaders(app: INestApplication): void {
  app.use(helmet({ contentSecurityPolicy: false }));
}

/**
 * Swagger lists every route, so production serves it only when
 * `SWAGGER_ENABLED=true`; other environments serve it unless it is `false`.
 */
export function shouldServeSwagger(
  nodeEnv: string | undefined,
  swaggerEnabled: string | undefined,
): boolean {
  if (swaggerEnabled === 'true') return true;
  if (swaggerEnabled === 'false') return false;
  return nodeEnv !== 'production';
}
