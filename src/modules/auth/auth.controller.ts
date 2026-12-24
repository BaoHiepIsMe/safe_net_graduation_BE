import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import {
  type ChangePasswordDto,
  changePasswordSchema,
  type ForgotPasswordDto,
  forgotPasswordSchema,
  type LoginDto,
  loginSchema,
  type RefreshTokenDto,
  refreshTokenSchema,
  type RegisterDto,
  registerSchema,
  type ResetPasswordDto,
  resetPasswordSchema,
} from './dto/auth.dto';
import { AllowRecoverySession } from '../../common/decorators/allow-recovery-session.decorator';
import { Public } from '../../common/decorators/public.decorator';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/current-user.decorator';
import { CurrentAccessToken } from '../../common/decorators/current-access-token.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  ApiStandardErrors,
  authUserSchema,
  loginResultDataSchema,
  messageDataSchema,
  refreshSuccessDataSchema,
  registerSuccessDataSchema,
  successSchema,
} from '../../common/swagger/api-docs';
import { UnauthorizedError } from '../../common/errors/app.error';

const emailPasswordSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['email', 'password'],
  properties: {
    email: { type: 'string', format: 'email', maxLength: 254 },
    password: {
      type: 'string',
      format: 'password',
      minLength: 8,
      maxLength: 128,
    },
  },
};

const loginDeviceProperties = {
  device: {
    type: 'object',
    additionalProperties: false,
    required: ['installationId', 'platform'],
    properties: {
      installationId: { type: 'string', format: 'uuid' },
      name: { type: 'string', minLength: 1, maxLength: 100 },
      platform: { type: 'string', enum: ['android', 'ios'] },
    },
  },
  verification: {
    type: 'object',
    additionalProperties: false,
    required: ['challengeId', 'code'],
    description: 'Mã trong email; phải kèm device đã xin mã',
    properties: {
      challengeId: { type: 'string', format: 'uuid' },
      code: { type: 'string', pattern: '^\\d{6}$' },
    },
  },
};

@ApiTags('Auth & Profiles')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Đăng ký bằng email, số điện thoại và thông tin profile',
    description:
      'Tạo tài khoản đã xác minh sẵn và lưu thông tin profile (gồm uiMode). Có thể đăng nhập ngay sau khi đăng ký.',
  })
  @ApiBody({
    schema: {
      ...emailPasswordSchema,
      required: [
        'email',
        'password',
        'phoneNumber',
        'fullName',
        'gender',
        'dateOfBirth',
      ],
      properties: {
        ...emailPasswordSchema.properties,
        email: { type: 'string', format: 'email', maxLength: 150 },
        fullName: { type: 'string', minLength: 2, maxLength: 100 },
        phoneNumber: {
          type: 'string',
          pattern: '^\\+?[1-9]\\d{7,14}$',
          description: 'Số quốc tế có mã quốc gia, ví dụ +84912345678',
        },
        gender: { type: 'string', enum: ['male', 'female', 'other'] },
        dateOfBirth: {
          type: 'string',
          format: 'date',
          example: '2000-01-15',
          description: 'Ngày hợp lệ theo YYYY-MM-DD, không ở tương lai',
        },
        uiMode: {
          type: 'string',
          enum: ['adult', 'assisted'],
          description:
            'Tùy chọn; dưới 13 tuổi hệ thống tự ép kid, từ 60 tuổi mặc định assisted',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    schema: successSchema(registerSuccessDataSchema),
  })
  @ApiStandardErrors(400, 409, 429, 500)
  register(@Body(new ZodValidationPipe(registerSchema)) dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Public()
  @Post('login')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Đăng nhập bằng email hoặc số điện thoại và mật khẩu',
    description:
      'Gửi đúng một trong email hoặc phoneNumber. Số điện thoại là định danh của cùng tài khoản email; Supabase Auth kiểm tra mật khẩu và trạng thái xác nhận email. Khi bật SINGLE_DEVICE_LOGIN và tài khoản đang ở máy khác: trả status code_required (mã 6 số đã gửi qua email; gọi lại với cùng mật khẩu, device và verification) hoặc sos_active (máy kia đang có SOS chưa xong). Gọi lại không kèm verification để gửi mã mới.',
  })
  @ApiBody({
    schema: {
      oneOf: [
        {
          ...emailPasswordSchema,
          properties: {
            ...emailPasswordSchema.properties,
            password: {
              type: 'string',
              format: 'password',
              minLength: 1,
              maxLength: 128,
            },
            ...loginDeviceProperties,
          },
        },
        {
          type: 'object',
          additionalProperties: false,
          required: ['phoneNumber', 'password'],
          properties: {
            phoneNumber: {
              type: 'string',
              pattern: '^\\+?[1-9]\\d{7,14}$',
              example: '+84912345678',
            },
            password: {
              type: 'string',
              format: 'password',
              minLength: 1,
              maxLength: 128,
            },
            ...loginDeviceProperties,
          },
        },
      ],
    },
  })
  @ApiResponse({ status: 200, schema: successSchema(loginResultDataSchema) })
  @ApiStandardErrors(400, 401, 403, 422, 429, 500, 503)
  login(@Body(new ZodValidationPipe(loginSchema)) dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Làm mới Supabase session' })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['refreshToken'],
      properties: { refreshToken: { type: 'string', maxLength: 4096 } },
    },
  })
  @ApiResponse({ status: 200, schema: successSchema(refreshSuccessDataSchema) })
  @ApiStandardErrors(400, 401, 429, 500, 503)
  refresh(
    @Body(new ZodValidationPipe(refreshTokenSchema)) dto: RefreshTokenDto,
  ) {
    return this.authService.refreshSession(dto.refreshToken);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Yêu cầu email khôi phục mật khẩu' })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['email'],
      properties: { email: { type: 'string', format: 'email' } },
    },
  })
  @ApiResponse({ status: 200, schema: successSchema(messageDataSchema) })
  @ApiStandardErrors(400, 429, 500)
  forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordSchema)) dto: ForgotPasswordDto,
  ) {
    return this.authService.forgotPassword(dto);
  }

  @ApiBearerAuth('JWT-auth')
  @AllowRecoverySession()
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đổi mật khẩu của user đã xác thực' })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['password'],
      properties: {
        password: { type: 'string', minLength: 8, maxLength: 128 },
      },
    },
  })
  @ApiResponse({ status: 200, schema: successSchema(messageDataSchema) })
  @ApiStandardErrors(400, 401, 422, 429, 500)
  resetPassword(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(resetPasswordSchema)) dto: ResetPasswordDto,
  ) {
    return this.authService.resetPassword(user.id, dto);
  }

  @ApiBearerAuth('JWT-auth')
  @Post('change-password')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Đổi mật khẩu sau khi kiểm tra mật khẩu hiện tại',
    description:
      'Phiên đang gọi được giữ; mọi phiên khác của tài khoản bị thu hồi. Sai mật khẩu hiện tại trả 422 CURRENT_PASSWORD_INCORRECT, không phải 401.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['currentPassword', 'newPassword'],
      properties: {
        currentPassword: {
          type: 'string',
          format: 'password',
          minLength: 1,
          maxLength: 128,
        },
        newPassword: {
          type: 'string',
          format: 'password',
          minLength: 8,
          maxLength: 128,
          description: 'Có chữ hoa, chữ thường, chữ số và ký tự đặc biệt',
        },
      },
    },
  })
  @ApiResponse({ status: 200, schema: successSchema(messageDataSchema) })
  @ApiStandardErrors(400, 401, 422, 429, 500, 503)
  changePassword(
    @CurrentUser() user: AuthUser,
    @CurrentAccessToken() accessToken: string | undefined,
    @Body(new ZodValidationPipe(changePasswordSchema)) dto: ChangePasswordDto,
  ) {
    if (!accessToken) throw new UnauthorizedError();
    return this.authService.changePassword(user, accessToken, dto);
  }

  @ApiBearerAuth('JWT-auth')
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Thu hồi Supabase session hiện tại' })
  @ApiResponse({
    status: 204,
    description: 'Đã đăng xuất, không có response body',
  })
  @ApiStandardErrors(401, 429, 500)
  async logout(
    @CurrentUser() user: AuthUser,
    @CurrentAccessToken() accessToken?: string,
  ): Promise<void> {
    if (!accessToken) throw new UnauthorizedError();
    await this.authService.logout(user, accessToken);
  }

  @ApiBearerAuth('JWT-auth')
  @Get('me')
  @ApiOperation({ summary: 'Thông tin auth user hiện tại' })
  @ApiResponse({ status: 200, schema: successSchema(authUserSchema) })
  @ApiStandardErrors(401, 429, 500)
  getMe(@CurrentUser() user: AuthUser) {
    return { id: user.id, email: user.email, phone: user.phone };
  }
}
