import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentAccessToken } from '../../common/decorators/current-access-token.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { UnauthorizedError } from '../../common/errors/app.error';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import { SessionsService } from '../auth/sessions.service';
import { deviceIdParamSchema } from '../devices/dto/device.dto';
import type { DeviceIdParam } from '../devices/dto/device.dto';
import { AccountService } from './account.service';
import {
  accountDeletionBodySchema,
  accountDeletionSuccessSchema,
  accountExportSchema,
  accountSecuritySchema,
  confirmContactChangeBodySchema,
  contactChangeBodySchema,
  contactChangeStatusSchema,
  contactConfirmStatusSchema,
  signedInDevicesSchema,
} from './account.swagger';
import {
  accountDeletionSchema,
  confirmContactChangeSchema,
  contactChangeSchema,
} from './dto/account.dto';
import type {
  AccountDeletionDto,
  ConfirmContactChangeDto,
  ContactChangeDto,
} from './dto/account.dto';

/** Each checks a password or a code, so guessing must stay slow. */
const SENSITIVE = { default: { limit: 5, ttl: 60000 } };

@ApiBearerAuth('JWT-auth')
@ApiTags('Account')
@Controller('account')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly sessions: SessionsService,
  ) {}

  @Get('security')
  @ApiOperation({
    summary: 'Liên hệ đã xác thực, lần đổi mật khẩu và nhóm đang làm chủ',
  })
  @ApiResponse({ status: 200, schema: accountSecuritySchema })
  @ApiStandardErrors(401, 403, 429, 500)
  security(@CurrentUser() user: AuthUser) {
    return this.account.security(user);
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Thiết bị đang đăng nhập tài khoản này' })
  @ApiResponse({ status: 200, schema: signedInDevicesSchema })
  @ApiStandardErrors(401, 403, 429, 500)
  listSessions(@CurrentUser() user: AuthUser) {
    return this.sessions.list(user);
  }

  @Delete('sessions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Đăng xuất mọi thiết bị khác' })
  @ApiResponse({ status: 204, description: 'Đã đăng xuất; không có body' })
  @ApiStandardErrors(401, 403, 429, 500)
  async signOutOthers(@CurrentUser() user: AuthUser): Promise<void> {
    await this.sessions.signOutOthers(user);
  }

  @Delete('sessions/:deviceId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Đăng xuất một thiết bị khác' })
  @ApiParam({ name: 'deviceId', format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Đã đăng xuất; không có body' })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  async signOutDevice(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(deviceIdParamSchema)) params: DeviceIdParam,
  ): Promise<void> {
    await this.sessions.signOutDevice(user, params.deviceId);
  }

  @Post('contact-change')
  @Throttle(SENSITIVE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Kiểm tra mật khẩu rồi gửi mã OTP tới email/số điện thoại mới',
    description:
      'Gọi lại để gửi lại mã. status "changed" khi máy chủ xác thực được cấu hình tự xác nhận và không gửi mã.',
  })
  @ApiBody({ schema: contactChangeBodySchema })
  @ApiResponse({ status: 200, schema: contactChangeStatusSchema })
  @ApiStandardErrors(400, 401, 403, 409, 422, 429, 500, 503)
  requestContactChange(
    @CurrentUser() user: AuthUser,
    @CurrentAccessToken() accessToken: string | undefined,
    @Body(new ZodValidationPipe(contactChangeSchema)) dto: ContactChangeDto,
  ) {
    if (!accessToken) throw new UnauthorizedError();
    return this.account.requestContactChange(user, accessToken, dto);
  }

  @Post('contact-change/confirm')
  @Throttle(SENSITIVE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Xác nhận mã OTP và đổi email/số điện thoại đăng nhập',
    description:
      'status "current_code_required": cần thêm mã gửi tới email hiện tại (sentToCurrent = true).',
  })
  @ApiBody({ schema: confirmContactChangeBodySchema })
  @ApiResponse({ status: 200, schema: contactConfirmStatusSchema })
  @ApiStandardErrors(400, 401, 403, 409, 422, 429, 500, 503)
  confirmContactChange(
    @CurrentUser() user: AuthUser,
    @CurrentAccessToken() accessToken: string | undefined,
    @Body(new ZodValidationPipe(confirmContactChangeSchema))
    dto: ConfirmContactChangeDto,
  ) {
    if (!accessToken) throw new UnauthorizedError();
    return this.account.confirmContactChange(user, accessToken, dto);
  }

  @Post('deletion')
  @Throttle(SENSITIVE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Khóa tài khoản ngay và xóa vĩnh viễn sau 30 ngày',
    description: 'Đăng nhập lại trong 30 ngày sẽ hủy yêu cầu.',
  })
  @ApiBody({ schema: accountDeletionBodySchema })
  @ApiResponse({ status: 200, schema: accountDeletionSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 422, 429, 500, 503)
  requestDeletion(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(accountDeletionSchema)) dto: AccountDeletionDto,
  ) {
    return this.account.requestDeletion(user, dto);
  }

  @Get('export')
  @Throttle(SENSITIVE)
  @ApiOperation({ summary: 'Bản sao dữ liệu cá nhân của tài khoản' })
  @ApiResponse({ status: 200, schema: accountExportSchema })
  @ApiStandardErrors(401, 403, 429, 500)
  exportData(@CurrentUser() user: AuthUser) {
    return this.account.exportData(user.id);
  }
}
