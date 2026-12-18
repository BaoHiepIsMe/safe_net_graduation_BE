import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/infrastructure/database/prisma.service';
import { SupabaseService } from '../src/infrastructure/supabase/supabase.service';
import { RealtimeGateway } from '../src/infrastructure/realtime/realtime.gateway';
import { FirebaseService } from '../src/infrastructure/firebase/firebase.service';
import { PhoneTimeService } from '../src/modules/phone-management/phone-time.service';
import { DobChangeService } from '../src/modules/profiles/dob-change/dob-change.service';
import { FamiliesService } from '../src/modules/families/families.service';

const ID = '11111111-1111-4111-8111-111111111111';
const FAMILY = '22222222-2222-4222-8222-222222222222';
describe('Notification completion HTTP contracts', () => {
  let app: INestApplication;
  const time = {
    status: jest.fn().mockResolvedValue({ canRequest: true, requests: [] }),
    request: jest
      .fn()
      .mockResolvedValue({ id: ID, status: 'pending', minutes: 15 }),
    get: jest.fn().mockResolvedValue({ id: ID, canDecide: true }),
    decide: jest
      .fn()
      .mockResolvedValue({ id: ID, status: 'rejected', reason: 'Đến giờ học' }),
  };
  const dob = {
    decide: jest.fn().mockResolvedValue({
      id: ID,
      status: 'rejected',
      rejectionReason: 'Chưa đúng ngày sinh',
    }),
  };
  const families = {
    rejectJoinRequest: jest
      .fn()
      .mockResolvedValue({ id: ID, status: 'rejected' }),
  };
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SupabaseService)
      .useValue({
        verifyToken: jest.fn((token: string) =>
          Promise.resolve(token === 'valid' ? { id: ID } : null),
        ),
      })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(RealtimeGateway)
      .useValue({ emitToUser: jest.fn() })
      .overrideProvider(FirebaseService)
      .useValue({ sendDataMessage: jest.fn() })
      .overrideProvider(PhoneTimeService)
      .useValue(time)
      .overrideProvider(DobChangeService)
      .useValue(dob)
      .overrideProvider(FamiliesService)
      .useValue(families)
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });
  afterAll(async () => app.close());
  it('requires an authenticated token for requests and decisions', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/phone-management/me/time-requests')
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/v1/phone-management/time-requests/${ID}/decide`)
      .send({ approve: true })
      .expect(401);
  });
  it('returns the normal API envelope and forwards the authenticated user', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/phone-management/me/time-requests')
      .auth('valid', { type: 'bearer' })
      .expect(200);
    expect(response.body.data).toEqual({ canRequest: true, requests: [] });
    expect(time.status).toHaveBeenCalledWith(ID);
  });
  it('accepts a client request ID but rejects injected amount/user fields', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/phone-management/me/time-requests')
      .auth('valid', { type: 'bearer' })
      .send({ clientRequestId: ID })
      .expect(201);
    expect(time.request).toHaveBeenCalledWith(ID, ID);
    await request(app.getHttpServer())
      .post('/api/v1/phone-management/me/time-requests')
      .auth('valid', { type: 'bearer' })
      .send({ clientRequestId: ID, minutes: 100, userId: FAMILY })
      .expect(400);
  });
  it('validates request IDs and reason length at the HTTP boundary', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/phone-management/time-requests/not-a-uuid')
      .auth('valid', { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .post(`/api/v1/phone-management/time-requests/${ID}/decide`)
      .auth('valid', { type: 'bearer' })
      .send({ approve: false, reason: 'x'.repeat(501) })
      .expect(400);
  });
  it('forwards a trimmed refusal reason and returns the decision', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/phone-management/time-requests/${ID}/decide`)
      .auth('valid', { type: 'bearer' })
      .send({ approve: false, reason: '  Đến giờ học  ' })
      .expect(200)
      .expect((r) => expect(r.body.data.reason).toBe('Đến giờ học'));
    expect(time.decide).toHaveBeenCalledWith(ID, ID, false, 'Đến giờ học');
  });
  it('DOB rejection accepts and returns a reason, without changing approval contract', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/profiles/dob-change-requests/${ID}/reject`)
      .auth('valid', { type: 'bearer' })
      .send({ reason: '  Chưa đúng ngày sinh  ' })
      .expect(200)
      .expect((r) =>
        expect(r.body.data.rejectionReason).toBe('Chưa đúng ngày sinh'),
      );
    expect(dob.decide).toHaveBeenCalledWith(
      ID,
      ID,
      false,
      expect.any(Date),
      'Chưa đúng ngày sinh',
    );
    await request(app.getHttpServer())
      .post(`/api/v1/profiles/dob-change-requests/${ID}/reject`)
      .auth('valid', { type: 'bearer' })
      .send({ reason: 'x'.repeat(501) })
      .expect(400);
  });
  it('family rejection accepts an optional reason and preserves old empty calls', async () => {
    const path = `/api/v1/families/${FAMILY}/join-requests/${ID}/reject`;
    await request(app.getHttpServer())
      .post(path)
      .auth('valid', { type: 'bearer' })
      .send({ reason: 'Không đúng nhóm' })
      .expect(200);
    expect(families.rejectJoinRequest).toHaveBeenCalledWith(
      ID,
      FAMILY,
      ID,
      'Không đúng nhóm',
    );
    await request(app.getHttpServer())
      .post(path)
      .auth('valid', { type: 'bearer' })
      .expect(200);
  });
});
