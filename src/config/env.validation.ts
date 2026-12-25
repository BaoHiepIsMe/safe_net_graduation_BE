import { z } from 'zod';
import { parseTrustProxy } from '../bootstrap/trust-proxy';

const optionalNonEmptyString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

const optionalUrl = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().url().optional(),
);

export const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    APP_NAME: z.string().default('SafeNet-Backend'),
    API_PREFIX: z.string().default('api/v1'),
    CORS_ORIGIN: z.string().optional(),
    CORS_ORIGINS: z.string().optional(),
    DATABASE_URL: optionalUrl,
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(5),
    DATABASE_TRANSACTION_MAX_WAIT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(60000)
      .default(10000),
    SUPABASE_URL: optionalUrl,
    SUPABASE_ANON_KEY: optionalNonEmptyString,
    SUPABASE_SERVICE_ROLE_KEY: optionalNonEmptyString,
    SUPABASE_JWT_SECRET: optionalNonEmptyString,
    SUPABASE_AUTH_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(60000)
      .default(10000),
    FIREBASE_PROJECT_ID: optionalNonEmptyString,
    FIREBASE_CLIENT_EMAIL: optionalNonEmptyString,
    FIREBASE_PRIVATE_KEY: optionalNonEmptyString,
    SIGNAL_LOSS_ALERTS_ENABLED: z.enum(['true', 'false']).default('true'),
    SWAGGER_ENABLED: z.enum(['true', 'false']).optional(),
    /** One signed-in device per account; needs SMTP for the e-mailed codes. */
    SINGLE_DEVICE_LOGIN: z.enum(['true', 'false']).default('false'),
    SMTP_HOST: optionalNonEmptyString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_USER: optionalNonEmptyString,
    SMTP_PASSWORD: optionalNonEmptyString,
    MAIL_FROM_NAME: z.string().trim().min(1).max(60).default('SafeNet'),
    /** What the mail account may send in 24 hours (personal Gmail: 500). */
    MAIL_DAILY_LIMIT: z.coerce.number().int().min(1).default(500),
    THROTTLE_TTL: z.coerce.number().int().positive().default(60000),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
    MAX_BODY_SIZE: z
      .string()
      .regex(/^\d+(?:kb|mb)$/i)
      .default('1mb'),
    CALL_RING_TIMEOUT_SECONDS: z.coerce
      .number()
      .int()
      .min(15)
      .max(300)
      .default(45),
    TURN_URLS: optionalNonEmptyString,
    TURN_USERNAME: optionalNonEmptyString,
    TURN_CREDENTIAL: optionalNonEmptyString,
    TURN_SECRET: optionalNonEmptyString,
    GEMINI_API_KEY: optionalNonEmptyString,
    GEMINI_MODEL: z
      .string()
      .trim()
      .regex(/^[a-z0-9.-]{1,64}$/)
      .default('gemini-2.5-flash'),
    /** Public host cameras register to (Dahua Auto Register), no scheme. */
    CAMERA_GATEWAY_HOST: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9.-]{1,253}$/)
        .optional(),
    ),
    /** Reverse proxy in front of the API: hop count or addresses (see trust-proxy.ts). */
    TRUST_PROXY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .refine(
          (value) => parseTrustProxy(value) !== null,
          'Use a hop count (1-10) or proxy addresses such as loopback',
        )
        .optional(),
    ),
    CAMERA_GATEWAY_REGISTER_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .default(7000),
    /** Base URL of the media server that serves camera streams (HLS). */
    CAMERA_MEDIA_BASE_URL: optionalUrl,
    /** Shared secret the camera gateway and AI worker present to the API. */
    CAMERA_SERVICE_TOKEN: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
    /** Signs short-lived camera view tokens checked by the media server. */
    CAMERA_VIEW_TOKEN_SECRET: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
    /**
     * AES-256 key (32 bytes, base64) sealing the camera logins the gateway
     * uses to sign in to gateway cameras. `openssl rand -base64 32`.
     */
    CAMERA_CREDENTIAL_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .trim()
        .refine(
          (value) => Buffer.from(value, 'base64').length === 32,
          'Must be 32 bytes, base64',
        )
        .optional(),
    ),
    /** Serves /admin; off, those routes answer 404. */
    ADMIN_PORTAL_ENABLED: z.enum(['true', 'false']).default('false'),
    /** Optional separate login for the portal; it only needs `safenet_admin`. */
    ADMIN_DATABASE_URL: optionalUrl,
    /** Where the admin web page is served, comma separated. */
    ADMIN_WEB_ORIGINS: optionalNonEmptyString,
    /**
     * 32 bytes, base64: seals staff sign-in tokens and rating comments.
     * `openssl rand -base64 32`. Losing it signs staff out and makes the
     * stored comments unreadable.
     */
    ADMIN_DATA_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .trim()
        .refine(
          (value) => Buffer.from(value, 'base64').length === 32,
          'Must be 32 bytes, base64',
        )
        .optional(),
    ),
    ADMIN_SESSION_IDLE_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(60)
      .default(15),
    ADMIN_SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(12).default(8),
    ADMIN_STEP_UP_MINUTES: z.coerce.number().int().min(1).max(15).default(5),
    /** People a rating or usage figure must cover before it is shown. */
    ADMIN_STATS_MIN_GROUP: z.coerce.number().int().min(1).max(100).default(1),
    /** Signing a user out or suspending them also ends their SOS; see docs. */
    ADMIN_ACCOUNT_LOCK_ENABLED: z.enum(['true', 'false']).default('false'),
    /** Mailbox that gets a copy of each app rating; empty: SMTP_USER. */
    SUPPORT_EMAIL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.email().optional(),
    ),
    /** Youngest age that may rate the app, until the rules are settled. */
    RATING_MIN_AGE: z.coerce.number().int().min(0).max(18).default(18),
    DAILY_STATUS_DEFAULT_TIMEZONE: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .default('Asia/Ho_Chi_Minh')
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
          return true;
        } catch {
          return false;
        }
      }, 'Invalid IANA timezone'),
    DAILY_STATUS_GENERATION_GRACE_MINUTES: z.coerce
      .number()
      .int()
      .min(0)
      .max(720)
      .default(60),
  })
  .superRefine((config, ctx) => {
    if (config.SINGLE_DEVICE_LOGIN === 'true') {
      for (const field of [
        'SMTP_HOST',
        'SMTP_USER',
        'SMTP_PASSWORD',
      ] as const) {
        if (config[field]) continue;
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} is required when SINGLE_DEVICE_LOGIN is true`,
        });
      }
    }

    if (config.ADMIN_PORTAL_ENABLED === 'true') {
      const required = ['ADMIN_DATA_KEY'] as (
        'ADMIN_DATA_KEY' | 'ADMIN_WEB_ORIGINS'
      )[];
      if (config.NODE_ENV === 'production') required.push('ADMIN_WEB_ORIGINS');
      for (const field of required) {
        if (config[field]) continue;
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} is required when ADMIN_PORTAL_ENABLED is true`,
        });
      }
    }

    if (config.NODE_ENV !== 'production') return;

    const requiredProductionFields = [
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'DATABASE_URL',
    ] as const;

    for (const field of requiredProductionFields) {
      if (!config[field]) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} is required in production`,
        });
      }
    }

    const origins = config.CORS_ORIGINS || config.CORS_ORIGIN;
    if (
      !origins ||
      origins.split(',').some((origin) => origin.trim() === '*')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'A non-wildcard CORS allowlist is required in production',
      });
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    const errorDetails = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join(', ');
    throw new Error(`Environment validation failed: ${errorDetails}`);
  }
  return result.data;
}
