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
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import { familyIdParamSchema } from './dto/family.dto';
import type { FamilyIdParam } from './dto/family.dto';
import {
  kinLinkBodySchema,
  kinLinkFromSpecSchema,
  kinLinkParamSchema,
  kinLinkPreviewNewSchema,
} from './dto/kin-link.dto';
import type {
  KinLinkBody,
  KinLinkFromSpecBody,
  KinLinkParam,
  KinLinkPreviewNewBody,
} from './dto/kin-link.dto';
import { KinLinksService } from './kin-links.service';
import {
  kinLinkBodySchema as kinLinkBodyDoc,
  kinLinkListSuccessSchema,
  kinLinkOptionalSuccessSchema,
  kinAttentionSuccessSchema,
  kinLinkFromSpecBodyDoc,
  kinLinkPreviewNewBodyDoc,
  kinLinkPreviewNewSuccessSchema,
  kinLinkPreviewSuccessSchema,
  kinLinkSuccessSchema,
} from './kin-links.swagger';

@ApiBearerAuth('JWT-auth')
@ApiTags('Family Kinship')
@Controller('families/:familyId/kin-links')
export class KinLinksController {
  constructor(private readonly kinLinks: KinLinksService) {}

  @Get()
  @ApiOperation({
    summary:
      'Quan hệ trong gia đình: đã xác nhận, và các đề xuất người gọi được thấy',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: kinLinkListSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  list(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.kinLinks.list(user.id, params.familyId);
  }

  @Get('attention')
  @ApiOperation({
    summary:
      'Cần xác nhận: đề xuất chờ người gọi, danh xưng mâu thuẫn, gợi ý từ nhãn cũ (quản lý)',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: kinAttentionSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  attention(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.kinLinks.attention(user.id, params.familyId);
  }

  @Post('spec')
  @ApiOperation({
    summary:
      'Tạo / sửa liên kết dạng "M là X của Y" (như form quan hệ). Quản lý: có hiệu lực ngay; thành viên: đề xuất',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: kinLinkFromSpecBodyDoc })
  @ApiResponse({ status: 201, schema: kinLinkSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  createFromSpec(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Body(new ZodValidationPipe(kinLinkFromSpecSchema))
    body: KinLinkFromSpecBody,
  ) {
    return this.kinLinks.createFromSpec(user.id, params.familyId, body);
  }

  @Post()
  @ApiOperation({
    summary:
      'Tạo quan hệ: quản lý tạo là có hiệu lực ngay; người trong cuộc tạo thì chờ xác nhận',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: kinLinkBodyDoc })
  @ApiResponse({ status: 201, schema: kinLinkSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 409, 422, 429, 500)
  create(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Body(new ZodValidationPipe(kinLinkBodySchema)) body: KinLinkBody,
  ) {
    return this.kinLinks.create(user.id, params.familyId, body);
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Tính thử danh xưng với một quan hệ giả định, không lưu',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: kinLinkBodyDoc })
  @ApiResponse({ status: 200, schema: kinLinkPreviewSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 422, 429, 500)
  preview(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Body(new ZodValidationPipe(kinLinkBodySchema)) body: KinLinkBody,
  ) {
    return this.kinLinks.preview(user.id, params.familyId, body);
  }

  @Post('preview-new')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Quan hệ dự kiến khi mời / duyệt: người mới sẽ là gì của từng thành viên (không lưu, chỉ quản lý)',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: kinLinkPreviewNewBodyDoc })
  @ApiResponse({ status: 200, schema: kinLinkPreviewNewSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 422, 429, 500)
  previewNew(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Body(new ZodValidationPipe(kinLinkPreviewNewSchema))
    body: KinLinkPreviewNewBody,
  ) {
    return this.kinLinks.previewNew(user.id, params.familyId, body);
  }

  @Post(':linkId/replace')
  @ApiOperation({
    summary:
      'Sửa quan hệ: quản lý sửa là có hiệu lực ngay; người trong cuộc tạo đề xuất thay thế',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'linkId', format: 'uuid' })
  @ApiBody({ schema: kinLinkBodyDoc })
  @ApiResponse({ status: 201, schema: kinLinkSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  replace(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(kinLinkParamSchema)) params: KinLinkParam,
    @Body(new ZodValidationPipe(kinLinkBodySchema)) body: KinLinkBody,
  ) {
    return this.kinLinks.replace(user.id, params.familyId, params.linkId, body);
  }

  @Delete(':linkId')
  @ApiOperation({
    summary:
      'Xoá quan hệ (quản lý), rút/từ chối đề xuất, hoặc đề xuất xoá quan hệ đã xác nhận',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'linkId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: kinLinkOptionalSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 429, 500)
  remove(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(kinLinkParamSchema)) params: KinLinkParam,
  ) {
    return this.kinLinks.remove(user.id, params.familyId, params.linkId);
  }

  @Post(':linkId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đồng ý một đề xuất (người kia hoặc quản lý)' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'linkId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: kinLinkOptionalSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  confirm(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(kinLinkParamSchema)) params: KinLinkParam,
  ) {
    return this.kinLinks.confirm(user.id, params.familyId, params.linkId);
  }

  @Post(':linkId/reject')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Từ chối hoặc rút một đề xuất' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'linkId', format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Đã xoá đề xuất; không có body' })
  @ApiStandardErrors(400, 401, 403, 404, 409, 429, 500)
  async reject(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(kinLinkParamSchema)) params: KinLinkParam,
  ): Promise<void> {
    await this.kinLinks.reject(user.id, params.familyId, params.linkId);
  }
}
