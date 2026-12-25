export default () => ({
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  swaggerEnabled: process.env.SWAGGER_ENABLED,
  appName: process.env.APP_NAME || 'SafeNet-Backend',
  apiPrefix: process.env.API_PREFIX || 'api/v1',
  database: {
    url: process.env.DATABASE_URL || '',
    poolMax: parseInt(process.env.DATABASE_POOL_MAX || '5', 10),
    transactionMaxWaitMs: parseInt(
      process.env.DATABASE_TRANSACTION_MAX_WAIT_MS || '10000',
      10,
    ),
  },
  corsOrigins: (process.env.CORS_ORIGINS || process.env.CORS_ORIGIN || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  supabase: {
    url: process.env.SUPABASE_URL || '',
    anonKey: process.env.SUPABASE_ANON_KEY || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    jwtSecret: process.env.SUPABASE_JWT_SECRET || '',
    authTimeoutMs: parseInt(
      process.env.SUPABASE_AUTH_TIMEOUT_MS || '10000',
      10,
    ),
  },
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: process.env.FIREBASE_PRIVATE_KEY
      ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      : '',
  },
  throttle: {
    ttl: parseInt(process.env.THROTTLE_TTL || '60000', 10),
    limit: parseInt(process.env.THROTTLE_LIMIT || '100', 10),
  },
  maxBodySize: process.env.MAX_BODY_SIZE || '1mb',
  singleDeviceLogin: process.env.SINGLE_DEVICE_LOGIN === 'true',
  mail: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASSWORD || '',
    fromName: process.env.MAIL_FROM_NAME || 'SafeNet',
    dailyLimit: parseInt(process.env.MAIL_DAILY_LIMIT || '500', 10),
  },
  calls: {
    ringTimeoutSeconds: parseInt(
      process.env.CALL_RING_TIMEOUT_SECONDS || '45',
      10,
    ),
    turnUrls: (process.env.TURN_URLS || '')
      .split(',')
      .map((url) => url.trim())
      .filter(Boolean),
    turnUsername: process.env.TURN_USERNAME || '',
    turnCredential: process.env.TURN_CREDENTIAL || '',
    turnSecret: process.env.TURN_SECRET || '',
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  },
  signalLoss: {
    enabled: (process.env.SIGNAL_LOSS_ALERTS_ENABLED || 'true') !== 'false',
  },
  cameras: {
    gatewayHost: process.env.CAMERA_GATEWAY_HOST || '',
    gatewayRegisterPort: parseInt(
      process.env.CAMERA_GATEWAY_REGISTER_PORT || '7000',
      10,
    ),
    mediaBaseUrl: process.env.CAMERA_MEDIA_BASE_URL || '',
    serviceToken: process.env.CAMERA_SERVICE_TOKEN || '',
    viewTokenSecret: process.env.CAMERA_VIEW_TOKEN_SECRET || '',
    credentialKey: process.env.CAMERA_CREDENTIAL_KEY || '',
  },
  admin: {
    enabled: process.env.ADMIN_PORTAL_ENABLED === 'true',
    databaseUrl:
      process.env.ADMIN_DATABASE_URL || process.env.DATABASE_URL || '',
    webOrigins: (process.env.ADMIN_WEB_ORIGINS || 'http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    dataKey: process.env.ADMIN_DATA_KEY || '',
    sessionIdleMinutes: parseInt(
      process.env.ADMIN_SESSION_IDLE_MINUTES || '15',
      10,
    ),
    sessionMaxHours: parseInt(process.env.ADMIN_SESSION_MAX_HOURS || '8', 10),
    stepUpMinutes: parseInt(process.env.ADMIN_STEP_UP_MINUTES || '5', 10),
    statsMinGroup: parseInt(process.env.ADMIN_STATS_MIN_GROUP || '1', 10),
    accountLockEnabled: process.env.ADMIN_ACCOUNT_LOCK_ENABLED === 'true',
  },
  support: {
    email: process.env.SUPPORT_EMAIL || process.env.SMTP_USER || '',
    ratingMinAge: parseInt(process.env.RATING_MIN_AGE || '18', 10),
  },
  dailyStatus: {
    defaultTimezone:
      process.env.DAILY_STATUS_DEFAULT_TIMEZONE || 'Asia/Ho_Chi_Minh',
    generationGraceMinutes: parseInt(
      process.env.DAILY_STATUS_GENERATION_GRACE_MINUTES || '60',
      10,
    ),
  },
});
