import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminDb } from '../core/admin-db.service';
import {
  Actor,
  type AdminActor,
  AdminSelfRoute,
} from '../core/admin-route.decorator';

/** A staff member's own record: always the caller's, never by parameter. */
@Injectable()
export class AdminMeService {
  constructor(private readonly db: AdminDb) {}

  async read(actor: AdminActor) {
    await this.db.recordSystem(
      { action: 'me.read', staff: staffOf(actor) },
      'ok',
      actor.correlationId,
    );
    const staff = await this.db.system.adminStaff.findUniqueOrThrow({
      where: { id: actor.staffId },
      select: {
        code: true,
        displayName: true,
        email: true,
        role: true,
        activatedAt: true,
        authSubject: true,
      },
    });
    const [factor] = await this.db.system.$queryRaw<{ since: Date }[]>`
      SELECT min(updated_at) AS since FROM auth.mfa_factors
      WHERE user_id = ${staff.authSubject}::uuid AND status::text = 'verified'
      HAVING count(*) > 0`;
    const sessions = await this.db.system.adminSession.findMany({
      where: {
        staffId: actor.staffId,
        endedAt: null,
        stage: 'active',
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        createdAt: true,
        lastSeenAt: true,
        expiresAt: true,
      },
    });
    const { authSubject: _, ...profile } = staff;
    return {
      ...profile,
      mfaEnabledAt: factor?.since ?? null,
      sessions: sessions.map(({ id, createdAt, ...session }) => ({
        ...session,
        startedAt: createdAt,
        current: id === actor.sessionId,
      })),
    };
  }

  async endOtherSessions(actor: AdminActor) {
    await this.db.recordSystem(
      { action: 'me.end_sessions', staff: staffOf(actor) },
      'ok',
      actor.correlationId,
    );
    await this.db.system.adminSession.updateMany({
      where: {
        staffId: actor.staffId,
        endedAt: null,
        id: { not: actor.sessionId },
      },
      data: { endedAt: new Date(), endReason: 'signed_out' },
    });
  }
}

const staffOf = (actor: AdminActor) => ({
  id: actor.staffId,
  code: actor.code,
  role: actor.role,
});

@ApiTags('Admin: me')
@Controller('admin/me')
export class AdminMeController {
  constructor(private readonly me: AdminMeService) {}

  @AdminSelfRoute()
  @Get()
  @ApiOperation({ summary: 'Hồ sơ, MFA và phiên của chính nhân viên' })
  read(@Actor() actor: AdminActor) {
    return this.me.read(actor);
  }

  @AdminSelfRoute()
  @Post('sessions/end-others')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Kết thúc các phiên quản trị khác của mình' })
  endOthers(@Actor() actor: AdminActor) {
    return this.me.endOtherSessions(actor);
  }
}
