import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ErrorCode } from '../../common/constants/error-codes';
import {
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../../common/errors/app.error';
import { isMinor } from '../../common/utils/age.util';
import { secretMatches } from '../../common/utils/secret-compare.util';
import {
  CameraConnectionDto,
  CameraCursor,
  CameraListQueryDto,
  CameraLoginDto,
  CreateCameraDto,
  MediaAuthDto,
  UpdateCameraDto,
} from './dto/camera.dto';
import { RealtimeGateway } from '../../infrastructure/realtime/realtime.gateway';
import {
  openCameraLogin,
  parseCredentialKey,
  sealCameraLogin,
} from './camera-credentials.util';
import {
  signCameraViewToken,
  verifyCameraViewToken,
} from './camera-view-token';
import {
  CAMERA_GATEWAY_MEDIA_USER,
  CAMERA_PAIRING_TTL_MS,
  CAMERA_UPDATED_EVENT,
  CAMERA_VIEW_TOKEN_TTL_SECONDS,
} from './cameras.constants';
import {
  CameraPairing,
  CamerasRepository,
  InternalCameraRow,
} from './cameras.repository';

const cursorSchema = z
  .tuple([z.iso.datetime({ offset: true }), z.string().uuid()])
  .transform(([createdAt, id]) => ({ createdAt: new Date(createdAt), id }));

const uuidSchema = z.string().uuid();

type FamilyAccess = NonNullable<
  Awaited<ReturnType<CamerasRepository['getFamilyAccess']>>
>;

@Injectable()
export class CamerasService {
  private readonly logger = new Logger(CamerasService.name);

  constructor(
    private readonly repository: CamerasRepository,
    private readonly realtime: RealtimeGateway,
    private readonly config: ConfigService,
  ) {}

  async create(userId: string, familyId: string, dto: CreateCameraDto) {
    const pairing = dto.vendor === 'dahua' ? this.newPairing() : undefined;
    const result = await this.repository.create(userId, familyId, dto, pairing);
    if (result.outcome === 'forbidden') this.denied();
    if (result.outcome === 'invalid_members') this.invalidMembers();
    await this.broadcast(familyId, result.camera.id);
    return this.mapCamera(result.camera, true);
  }

  async list(userId: string, familyId: string, query: CameraListQueryDto) {
    const access = await this.requireReadAccess(userId, familyId);
    const admin = this.isCameraAdmin(access, userId);
    if (!admin && query.active !== 'true') {
      this.denied();
    }
    const cursor = query.cursor ? this.decodeCursor(query.cursor) : undefined;
    const rows = await this.repository.list(familyId, query, cursor);
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const last = pageRows.at(-1);
    return {
      data: pageRows.map((row) => this.mapCamera(row, admin)),
      pagination: {
        limit: query.limit,
        nextCursor:
          hasMore && last ? this.encodeCursor(last.createdAt, last.id) : null,
        hasMore,
      },
    };
  }

  async detail(userId: string, familyId: string, cameraId: string) {
    const access = await this.requireReadAccess(userId, familyId);
    const admin = this.isCameraAdmin(access, userId);
    const camera = await this.repository.find(familyId, cameraId);
    if (!camera || (!admin && camera.status !== 'active')) {
      this.notFound();
    }
    return this.mapCamera(camera, admin);
  }

  async update(
    userId: string,
    familyId: string,
    cameraId: string,
    dto: UpdateCameraDto,
  ) {
    const result = await this.repository.update(
      userId,
      familyId,
      cameraId,
      dto,
    );
    if (result.outcome === 'forbidden') this.denied();
    if (result.outcome === 'not_found') this.notFound();
    if (result.outcome === 'invalid_members') this.invalidMembers();
    if (result.outcome === 'invalid_configuration') {
      throw new BusinessRuleError(
        ErrorCode.CAMERA_INVALID_CONFIGURATION,
        'Chỉ camera kết nối qua SafeNet, có ít nhất một người được theo dõi, mới bật được phát hiện té ngã',
      );
    }
    await this.broadcast(familyId, cameraId);
    return this.mapCamera(result.camera, true);
  }

  async deactivate(userId: string, familyId: string, cameraId: string) {
    const result = await this.repository.deactivate(userId, familyId, cameraId);
    if (result.outcome === 'forbidden') this.denied();
    if (result.outcome === 'not_found') this.notFound();
    await this.broadcast(familyId, cameraId);
  }

  /** A new device id for a gateway camera that has to pair again. */
  async restartPairing(userId: string, familyId: string, cameraId: string) {
    const result = await this.repository.restartPairing(
      userId,
      familyId,
      cameraId,
      this.newPairing(),
    );
    if (result.outcome === 'forbidden') this.denied();
    if (result.outcome === 'not_found') this.notFound();
    if (result.outcome === 'invalid_configuration') {
      throw new BusinessRuleError(
        ErrorCode.CAMERA_INACTIVE,
        'Chỉ ghép nối lại được camera SafeNet đang hoạt động',
      );
    }
    await this.broadcast(familyId, cameraId);
    return this.mapCamera(result.camera, true);
  }

  /**
   * A short-lived token that lets the caller watch one camera's stream at
   * the media server. The stream address itself carries no secret.
   */
  async createViewToken(userId: string, familyId: string, cameraId: string) {
    await this.requireReadAccess(userId, familyId);
    const camera = await this.repository.find(familyId, cameraId);
    if (!camera || camera.status !== 'active') this.notFound();
    if (camera.vendor !== 'dahua') {
      throw new BusinessRuleError(
        ErrorCode.CAMERA_INVALID_CONFIGURATION,
        'Camera này không xem trực tiếp qua SafeNet được',
      );
    }
    const secret = this.cameraConfig('viewTokenSecret');
    const mediaBaseUrl = this.cameraConfig('mediaBaseUrl');
    if (!secret || !mediaBaseUrl) {
      throw new ServiceUnavailableError('Máy chủ xem camera chưa sẵn sàng');
    }
    const exp = Math.floor(Date.now() / 1000) + CAMERA_VIEW_TOKEN_TTL_SECONDS;
    return {
      token: signCameraViewToken({ cameraId, familyId, userId, exp }, secret),
      expiresAt: new Date(exp * 1000).toISOString(),
      streamUrl: `${mediaBaseUrl.replace(/\/+$/, '')}/${cameraId}/index.m3u8`,
    };
  }

  /**
   * A camera admin hands over the camera's own login, typed once in the app
   * on the home Wi-Fi, so the gateway can sign in to the camera. Stored
   * sealed; no response or log ever carries it.
   */
  async saveLogin(
    userId: string,
    familyId: string,
    cameraId: string,
    dto: CameraLoginDto,
  ) {
    const key = this.credentialKey();
    if (!key) {
      throw new ServiceUnavailableError('Máy chủ camera chưa được cấu hình');
    }
    const result = await this.repository.saveLogin(
      userId,
      familyId,
      cameraId,
      dto.username,
      (boundTo) => sealCameraLogin(key, boundTo, dto),
    );
    if (result.outcome === 'forbidden') this.denied();
    if (result.outcome === 'not_found') this.notFound();
    if (result.outcome === 'invalid_configuration') {
      throw new BusinessRuleError(
        ErrorCode.CAMERA_INACTIVE,
        'Chỉ lưu được đăng nhập cho camera SafeNet đang hoạt động',
      );
    }
  }

  /**
   * For the gateway: the device ids it should accept now, with the login
   * to sign in to each camera (null when none is on file or it cannot be
   * opened, e.g. after the key changed: the app has to send it again).
   */
  async listRegistrations() {
    const rows = await this.repository.listRegistrations(new Date());
    const key = this.credentialKey();
    return rows.map((row) => {
      const login =
        key && row.gatewaySecret
          ? openCameraLogin(key, row.id, row.gatewaySecret)
          : null;
      if (row.gatewaySecret && !login) {
        this.logger.warn('A stored camera login could not be opened');
      }
      return {
        cameraId: row.id,
        deviceId: row.registerDeviceId,
        streamPath: row.id,
        fallDetectionEnabled: row.fallDetectionEnabled,
        ...(row.floorConfigId &&
        row.familyAlertsEnabled &&
        row.fallDetectionEnabled
          ? { floorZones: row.floorZones, floorConfigId: row.floorConfigId }
          : {}),
        login,
      };
    });
  }

  /** For the gateway: a registered camera came online or went offline. */
  async reportConnection(deviceId: string, dto: CameraConnectionDto) {
    const result = await this.repository.reportConnection(
      deviceId,
      dto,
      new Date(),
    );
    if (!result) this.notFound();
    if (result.changed) {
      await this.broadcast(result.camera.familyId, result.camera.id);
    }
    return {
      cameraId: result.camera.id,
      streamPath: result.camera.id,
      fallDetectionEnabled: result.camera.fallDetectionEnabled,
    };
  }

  /**
   * The media server asks whether a request may go on. The gateway
   * publishes with the service token; a viewer reads with a view token
   * whose access is checked again here, so a removed member stops at once.
   */
  async authorizeMedia(dto: MediaAuthDto) {
    const path = dto.path.replace(/^\/+|\/+$/g, '');
    if (!uuidSchema.safeParse(path).success) this.mediaDenied();

    if (dto.action === 'publish') {
      const allowed =
        dto.user === CAMERA_GATEWAY_MEDIA_USER &&
        secretMatches(dto.password, this.cameraConfig('serviceToken'));
      if (!allowed || !(await this.repository.findStreamable(path))) {
        this.mediaDenied();
      }
      return;
    }

    if (dto.action !== 'read') this.mediaDenied();
    // The fall AI worker reads every camera with the service token.
    if (dto.user === CAMERA_GATEWAY_MEDIA_USER) {
      const allowed = secretMatches(
        dto.password,
        this.cameraConfig('serviceToken'),
      );
      if (!allowed || !(await this.repository.findStreamable(path))) {
        this.mediaDenied();
      }
      return;
    }
    const token =
      dto.token ||
      new URLSearchParams(dto.query).get('token') ||
      (dto.user === 'token' ? dto.password : '');
    const claims = verifyCameraViewToken(
      token,
      this.cameraConfig('viewTokenSecret'),
    );
    if (!claims || claims.cameraId !== path) this.mediaDenied();
    const camera = await this.repository.findStreamable(path);
    const access = await this.repository.getFamilyAccess(
      claims.userId,
      claims.familyId,
    );
    if (
      !camera ||
      camera.familyId !== claims.familyId ||
      !access ||
      access.isHired ||
      isMinor(access.profile?.dateOfBirth)
    ) {
      this.mediaDenied();
    }
  }

  /** After the write committed; a delivery failure never undoes it. */
  async broadcast(familyId: string, cameraId: string) {
    try {
      const userIds = await this.repository.memberUserIds(familyId);
      for (const userId of userIds) {
        this.realtime.emitToUser(userId, CAMERA_UPDATED_EVENT, {
          familyId,
          cameraId,
        });
      }
    } catch {
      this.logger.warn('Camera realtime delivery failed');
    }
  }

  private newPairing(): CameraPairing {
    if (!this.cameraConfig('gatewayHost')) {
      throw new ServiceUnavailableError('Máy chủ camera chưa được cấu hình');
    }
    return {
      deviceId: `sn-${randomBytes(8).toString('hex')}`,
      expiresAt: new Date(Date.now() + CAMERA_PAIRING_TTL_MS),
    };
  }

  private cameraConfig(
    key:
      | 'gatewayHost'
      | 'mediaBaseUrl'
      | 'serviceToken'
      | 'viewTokenSecret'
      | 'credentialKey',
  ): string {
    return this.config.get<string>(`cameras.${key}`) ?? '';
  }

  private credentialKey() {
    return parseCredentialKey(this.cameraConfig('credentialKey'));
  }

  private isCameraAdmin(access: FamilyAccess, userId: string) {
    return (
      (access.canManageCare && !access.isHired) ||
      access.family.ownerUserId === userId
    );
  }

  private async requireReadAccess(userId: string, familyId: string) {
    const access = await this.repository.getFamilyAccess(userId, familyId);
    if (!access || access.isHired || isMinor(access.profile?.dateOfBirth)) {
      this.denied();
    }
    return access;
  }

  /**
   * Safe metadata only: never the stream address or the serial number.
   * The device id to pair with goes only to camera admins, while pairing.
   */
  private mapCamera(row: InternalCameraRow, admin: boolean) {
    const gateway = row.vendor === 'dahua';
    const pairingOpen =
      gateway &&
      row.connectionStatus === 'pending' &&
      row.pairingExpiresAt !== null &&
      row.pairingExpiresAt.getTime() > Date.now();
    const paired =
      gateway && row.status === 'active' && row.connectionStatus !== 'pending';
    const monitoringStatus = paired
      ? (row.monitoringStatus ??
        (row.fallDetectionEnabled ? 'checking' : 'disabled'))
      : null;
    const connectivityStatus = !gateway
      ? ('unknown' as const)
      : row.connectionStatus === 'pending' && !pairingOpen
        ? ('pairing_expired' as const)
        : monitoringStatus === 'gateway_down' ||
            monitoringStatus === 'camera_offline'
          ? 'offline'
          : (row.connectionStatus as 'pending' | 'online' | 'offline');
    return {
      id: row.id,
      familyId: row.familyId,
      name: row.name,
      locationLabel: row.locationLabel,
      vendor: row.vendor,
      isActive: row.status === 'active',
      connectivityStatus,
      monitoringStatus,
      lastOnlineAt: row.lastOnlineAt,
      model: row.model,
      fallDetectionEnabled: row.fallDetectionEnabled,
      familyAlertsEnabled: row.familyAlertsEnabled,
      ...(admin && gateway ? { floorZones: row.floorZones } : {}),
      monitoredMemberIds: row.monitoredMembers.map((m) => m.memberId),
      hasConnectionConfiguration: gateway || Boolean(row.connectionUrl),
      /** The gateway has a login for this camera (never the login itself). */
      hasLogin: gateway && row.gatewayUsername !== null,
      pairing:
        admin && pairingOpen
          ? {
              deviceId: row.registerDeviceId,
              gatewayHost: this.cameraConfig('gatewayHost'),
              gatewayPort: this.config.get<number>(
                'cameras.gatewayRegisterPort',
              ),
              expiresAt: row.pairingExpiresAt,
            }
          : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private encodeCursor(createdAt: Date, id: string) {
    return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString(
      'base64url',
    );
  }

  private decodeCursor(value: string): CameraCursor {
    try {
      const parsed = cursorSchema.safeParse(
        Buffer.from(value, 'base64url').toString('utf8').split('|'),
      );
      if (!parsed.success) throw new Error('invalid cursor');
      return parsed.data;
    } catch {
      throw new ValidationError(
        [{ path: ['cursor'], message: 'Invalid camera cursor' }],
        'Invalid cursor',
      );
    }
  }

  private invalidMembers(): never {
    throw new BusinessRuleError(
      ErrorCode.CAMERA_INVALID_CONFIGURATION,
      'Người được theo dõi phải là thành viên đã tham gia gia đình này',
    );
  }

  private mediaDenied(): never {
    throw new UnauthorizedError('Không được xem camera này');
  }

  private denied(): never {
    throw new ForbiddenError(
      'Camera access denied',
      ErrorCode.CAMERA_ACCESS_DENIED,
    );
  }

  private notFound(): never {
    throw new NotFoundError('Camera not found', ErrorCode.CAMERA_NOT_FOUND);
  }
}
