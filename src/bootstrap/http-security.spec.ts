import { Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';

import { applySecurityHeaders, shouldServeSwagger } from './http-security';

@Controller()
class PingController {
  @Get('ping')
  ping() {
    return { ok: true };
  }
}

describe('http security', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PingController],
    }).compile();
    app = moduleRef.createNestApplication();
    applySecurityHeaders(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('sends the security headers and hides the framework', async () => {
    const response = await request(app.getHttpServer()).get('/ping');

    expect(response.status).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['strict-transport-security']).toContain('max-age=');
    expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['content-security-policy']).toBeUndefined();
  });

  it('serves Swagger in production only when enabled', () => {
    expect(shouldServeSwagger('production', undefined)).toBe(false);
    expect(shouldServeSwagger('production', 'true')).toBe(true);
    expect(shouldServeSwagger('development', undefined)).toBe(true);
    expect(shouldServeSwagger('test', undefined)).toBe(true);
    expect(shouldServeSwagger('development', 'false')).toBe(false);
  });
});
