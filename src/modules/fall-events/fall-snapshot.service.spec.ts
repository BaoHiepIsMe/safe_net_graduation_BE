import { ErrorCode } from '../../common/constants/error-codes';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import { SupabaseService } from '../../infrastructure/supabase/supabase.service';
import { FamilyAccessService } from '../families/family-access.service';
import { NotificationsService } from '../notifications/notifications.service';
import { cameraFallSnapshotSchema } from './dto/fall-event.dto';
import {
  FALL_EVENT_UPDATED_EVENT,
  FALL_SNAPSHOT_BUCKET,
  FALL_SNAPSHOT_MAX_BYTES,
  FALL_SNAPSHOT_URL_TTL_SECONDS,
} from './fall-events.constants';
import { FallEventsRepository } from './fall-events.repository';
import { FallEventsService } from './fall-events.service';

const FAMILY = '33333333-3333-4333-8333-333333333333';
const CHILD = '55555555-5555-4555-8555-555555555555';
const FALL = '77777777-7777-4777-8777-777777777777';
const CAMERA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MANAGER = '11111111-1111-4111-8111-111111111111';
const PATH = `${FAMILY}/${FALL}.jpg`;
const SIGNED = 'https://storage.example/signed/fall.jpg?token=t';

const jpeg = (size = 64) => {
  const bytes = Buffer.alloc(size, 0x11);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
};

const cameraRow = (overrides: Record<string, unknown> = {}) => ({
  id: FALL,
  family_id: FAMILY,
  member_id: null,
  source_type: 'camera',
  device_id: null,
  camera_id: CAMERA,
  camera_alerts_muted: false,
  confidence_score: 0.9,
  status: 'detected',
  latitude: null,
  longitude: null,
  detected_at: new Date('2026-12-18T01:00:00Z'),
  resolved_at: null,
  note: null,
  sos_client_request_id: null,
  false_alarm_reported_at: null,
  image_url: null,
  FamilyMember: null,
  Profile: null,
  Camera: { id: CAMERA, name: 'PhÃ²ng khÃ¡ch', locationLabel: 'Táº§ng 1' },
  Device: null,
  ...overrides,
});

describe('FallEventsService camera snapshots', () => {
  const setup = (opts: { supabase?: boolean } = {}) => {
    const repository = {
      findCameraFall: jest.fn().mockResolvedValue(cameraRow()),
      setSnapshotPath: jest
        .fn()
        .mockResolvedValue(cameraRow({ image_url: PATH })),
      sosEventIds: jest.fn().mockResolvedValue(new Map()),
      monitoredMemberIds: jest
        .fn()
        .mockResolvedValue(new Map([[CAMERA, [CHILD]]])),
    };
    const access = {
      listManagersFor: jest.fn().mockResolvedValue([{ userId: MANAGER }]),
    };
    const realtime = { emitToUser: jest.fn() };
    const bucket = {
      upload: jest
        .fn()
        .mockResolvedValue({ data: { path: PATH }, error: null }),
      createSignedUrls: jest.fn().mockResolvedValue({
        data: [{ path: PATH, signedUrl: SIGNED, error: null }],
        error: null,
      }),
    };
    const storageFrom = jest.fn().mockReturnValue(bucket);
    const supabase = {
      getAdminAuthClient: () => ({ storage: { from: storageFrom } }),
    };
    const service = new FallEventsService(
      repository as unknown as FallEventsRepository,
      access as unknown as FamilyAccessService,
      realtime as unknown as RealtimeGateway,
      {} as NotificationsService,
      opts.supabase === false
        ? undefined
        : (supabase as unknown as SupabaseService),
    );
    return { repository, realtime, bucket, storageFrom, service };
  };

  const send = (service: FallEventsService, bytes: Buffer) =>
    service.attachCameraSnapshot(CAMERA, FALL, {
      imageBase64: bytes.toString('base64'),
    });

  it('stores the JPEG privately under the family and returns a signed URL', async () => {
    const { repository, bucket, storageFrom, realtime, service } = setup();
    const result = await send(service, jpeg());

    expect(repository.findCameraFall).toHaveBeenCalledWith(CAMERA, FALL);
    expect(storageFrom).toHaveBeenCalledWith(FALL_SNAPSHOT_BUCKET);
    expect(bucket.upload).toHaveBeenCalledWith(PATH, expect.any(Buffer), {
      contentType: 'image/jpeg',
      upsert: true,
    });
    expect(repository.setSnapshotPath).toHaveBeenCalledWith(
      FALL,
      PATH,
      expect.any(Date),
    );
    expect(bucket.createSignedUrls).toHaveBeenCalledWith(
      [PATH],
      FALL_SNAPSHOT_URL_TTL_SECONDS,
    );
    expect(result).toMatchObject({ id: FALL, snapshotUrl: SIGNED });
    // The stored path itself never leaves the server.
    expect(JSON.stringify(result)).not.toContain(`"${PATH}"`);
    expect(realtime.emitToUser).toHaveBeenCalledWith(
      MANAGER,
      FALL_EVENT_UPDATED_EVENT,
      expect.objectContaining({ snapshotUrl: SIGNED }),
    );
  });

  it('rejects anything that is not a JPEG before touching storage', async () => {
    const { bucket, repository, service } = setup();
    await expect(
      send(service, Buffer.from('<svg></svg>')),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
    });
    expect(repository.findCameraFall).not.toHaveBeenCalled();
    expect(bucket.upload).not.toHaveBeenCalled();
  });

  it('rejects a JPEG over the size limit', async () => {
    const { bucket, service } = setup();
    await expect(
      send(service, jpeg(FALL_SNAPSHOT_MAX_BYTES + 1)),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    expect(bucket.upload).not.toHaveBeenCalled();
  });

  it('answers 404 for a fall this camera did not report', async () => {
    const { repository, bucket, service } = setup();
    repository.findCameraFall.mockResolvedValue(null);
    await expect(send(service, jpeg())).rejects.toMatchObject({
      code: ErrorCode.FALL_EVENT_NOT_FOUND,
    });
    expect(bucket.upload).not.toHaveBeenCalled();
  });

  it('answers 503 when storage is not configured or the upload fails', async () => {
    const off = setup({ supabase: false });
    await expect(send(off.service, jpeg())).rejects.toMatchObject({
      code: ErrorCode.DEPENDENCY_UNAVAILABLE,
    });

    const failing = setup();
    failing.bucket.upload.mockResolvedValue({
      data: null,
      error: new Error('boom'),
    });
    await expect(send(failing.service, jpeg())).rejects.toMatchObject({
      code: ErrorCode.DEPENDENCY_UNAVAILABLE,
    });
    expect(failing.repository.setSnapshotPath).not.toHaveBeenCalled();
  });

  it('a muted camera keeps the snapshot but pushes nothing', async () => {
    const { repository, realtime, service } = setup();
    repository.setSnapshotPath.mockResolvedValue(
      cameraRow({ image_url: PATH, camera_alerts_muted: true }),
    );
    await send(service, jpeg());
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('a signing failure gives a null URL instead of failing the request', async () => {
    const { bucket, service } = setup();
    bucket.createSignedUrls.mockResolvedValue({
      data: null,
      error: new Error('down'),
    });
    await expect(send(service, jpeg())).resolves.toMatchObject({
      snapshotUrl: null,
    });
  });
});

describe('cameraFallSnapshotSchema', () => {
  it('takes base64 only, with no other field', () => {
    const imageBase64 = jpeg().toString('base64');
    expect(cameraFallSnapshotSchema.safeParse({ imageBase64 }).success).toBe(
      true,
    );
    expect(
      cameraFallSnapshotSchema.safeParse({ imageBase64: 'not base64!' })
        .success,
    ).toBe(false);
    expect(
      cameraFallSnapshotSchema.safeParse({ imageBase64, path: 'x' }).success,
    ).toBe(false);
  });

  it('caps the encoded length at the size limit', () => {
    const tooBig = jpeg(FALL_SNAPSHOT_MAX_BYTES + 3).toString('base64');
    expect(
      cameraFallSnapshotSchema.safeParse({ imageBase64: tooBig }).success,
    ).toBe(false);
  });
});
