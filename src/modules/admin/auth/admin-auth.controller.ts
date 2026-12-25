import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import {
  AdminSelfRoute,
  AdminSignInRoute,
} from '../core/admin-route.decorator';
import type { AdminRequest } from '../core/admin.guard';
import { ApiZodBody, zod } from '../../../common/swagger/zod-body';
import { AdminAuthService } from './admin-auth.service';
import { clearCookie, cookieName, setCookie } from './admin-cookie';

const signInSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(150)),
  password: z.string().min(1).max(128),
});
const codeSchema = z.strictObject({ code: z.string().regex(/^\d{6}$/) });
const acceptInviteSchema = z.strictObject({
  token: z.string().regex(/^[\w-]{40,60}$/),
  password: z.string().min(12).max(128),
});

/** Each guesses at a secret, so it must stay slow. */
const SENSITIVE = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Admin: sign-in')
@Controller('admin/auth')
export class AdminAuthController {
  constructor(
    private readonly auth: AdminAuthService,
    private readonly config: ConfigService,
  ) {}

  @AdminSignInRoute('open')
  @Get('session')
  @ApiOperation({ summary: 'Phiên quản trị hiện tại và mã chống giả mạo' })
  session(@Req() request: AdminRequest) {
    return request.adminSession
      ? this.auth.describe(request.adminSession)
      : { stage: 'none' as const };
  }

  @AdminSignInRoute('open')
  @Throttle(SENSITIVE)
  @Post('sign-in')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bước 1: email và mật khẩu nhân viên' })
  @ApiZodBody(signInSchema)
  async signIn(
    @Body(zod(signInSchema)) dto: z.infer<typeof signInSchema>,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { token, step } = await this.auth.signIn(
      dto.email,
      dto.password,
      request.requestId,
    );
    setCookie(response, this.cookie, token);
    return { step, csrfToken: this.auth.csrfTokenOf(token) };
  }

  @AdminSignInRoute('mfa')
  @Throttle(SENSITIVE)
  @Post('mfa/enroll')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mã QR cho ứng dụng xác thực đầu tiên' })
  enroll(@Req() request: AdminRequest) {
    return this.auth.enroll(request.adminSession!);
  }

  @AdminSignInRoute('mfa')
  @Throttle(SENSITIVE)
  @Post('mfa/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bước 2: mã 6 số, mở phiên làm việc' })
  @ApiZodBody(codeSchema)
  verify(
    @Body(zod(codeSchema)) dto: z.infer<typeof codeSchema>,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.confirm(dto.code, request, response);
  }

  @AdminSelfRoute()
  @Throttle(SENSITIVE)
  @Post('step-up')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Nhập lại mã 6 số trước thao tác rủi ro' })
  @ApiZodBody(codeSchema)
  stepUp(
    @Body(zod(codeSchema)) dto: z.infer<typeof codeSchema>,
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.confirm(dto.code, request, response);
  }

  @AdminSignInRoute('open')
  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Đăng xuất khỏi trang quản trị' })
  async signOut(
    @Req() request: AdminRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    clearCookie(response, this.cookie);
    if (request.adminSession) {
      await this.auth.signOut(request.adminSession, request.requestId);
    }
  }

  @AdminSignInRoute('open')
  @Throttle(SENSITIVE)
  @Post('invites/accept')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Nhân viên được mời đặt mật khẩu lần đầu' })
  @ApiZodBody(acceptInviteSchema)
  acceptInvite(
    @Body(zod(acceptInviteSchema)) dto: z.infer<typeof acceptInviteSchema>,
    @Req() request: AdminRequest,
  ) {
    return this.auth.acceptInvite(dto.token, dto.password, request.requestId);
  }

  private async confirm(
    code: string,
    request: AdminRequest,
    response: Response,
  ) {
    const { token } = await this.auth.verify(
      request.adminSession!,
      code,
      request.requestId,
    );
    setCookie(response, this.cookie, token);
    return { csrfToken: this.auth.csrfTokenOf(token) };
  }

  private get cookie() {
    return cookieName(this.config.get<string>('nodeEnv') === 'production');
  }
}
