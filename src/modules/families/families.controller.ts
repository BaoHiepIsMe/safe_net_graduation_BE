import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ApiStandardErrors } from '../../common/swagger/api-docs';
import {
  approveJoinRequestSchema,
  rejectJoinRequestSchema,
  createFamilySchema,
  createInvitationSchema,
  familyIdParamSchema,
  familyInvitationParamSchema,
  familyMemberParamSchema,
  familyPaginationSchema,
  invitationIdParamSchema,
  joinFamilySchema,
  joinPreviewQuerySchema,
  memberIdParamSchema,
  transferOwnershipSchema,
  updateFamilySchema,
} from './dto/family.dto';
import type {
  ApproveJoinRequestDto,
  CreateFamilyDto,
  CreateInvitationDto,
  FamilyIdParam,
  FamilyInvitationParam,
  FamilyMemberParam,
  FamilyPaginationDto,
  InvitationIdParam,
  JoinFamilyDto,
  JoinPreviewQueryDto,
  MemberIdParam,
  TransferOwnershipDto,
  UpdateFamilyDto,
} from './dto/family.dto';
import { RestrictedFeature } from '../restrictions/restricted-feature.guard';
import { FamiliesService } from './families.service';
import {
  approveJoinRequestBodySchema,
  archivedFamilyDataSchema,
  createFamilyBodySchema,
  createFamilySuccessSchema,
  createInvitationBodySchema,
  familyDataSchema,
  familyMemberSuccessSchema,
  familySuccessSchema,
  familySummaryDataSchema,
  inviteCodeSuccessSchema,
  joinFamilyBodySchema,
  joinPreviewSuccessSchema,
  joinRequestDataSchema,
  ownJoinRequestDataSchema,
  paginatedSuccessSchema,
  pendingInvitationDataSchema,
  primaryFamilySuccessSchema,
  sentInvitationDataSchema,
  sentInvitationSuccessSchema,
  transferOwnershipBodySchema,
  updateFamilyBodySchema,
} from './families.swagger';

@ApiBearerAuth('JWT-auth')
@ApiTags('Families')
@Controller('families')
export class FamiliesController {
  constructor(private readonly familiesService: FamiliesService) {}

  @Post()
  @ApiOperation({ summary: 'Tạo gia đình và membership quản lý ban đầu' })
  @ApiBody({ schema: createFamilyBodySchema })
  @ApiResponse({ status: 201, schema: createFamilySuccessSchema })
  @ApiStandardErrors(400, 401, 403, 409, 422, 429, 500)
  createFamily(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(createFamilySchema)) dto: CreateFamilyDto,
  ) {
    return this.familiesService.createFamily(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Liệt kê các gia đình user đang là thành viên' })
  @ApiQuery({ name: 'page', required: false, type: Number, minimum: 1 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 100,
  })
  @ApiResponse({
    status: 200,
    schema: paginatedSuccessSchema(familyDataSchema),
  })
  @ApiStandardErrors(400, 401, 429, 500)
  listFamilies(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(familyPaginationSchema))
    pagination: FamilyPaginationDto,
  ) {
    return this.familiesService.listFamilies(user.id, pagination);
  }

  @Get('archived')
  @ApiOperation({
    summary: 'Các nhóm người gọi làm chủ và đã lưu trữ (khôi phục được)',
  })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        message: { type: 'string' },
        data: { type: 'array', items: archivedFamilyDataSchema },
      },
    },
  })
  @ApiStandardErrors(401, 429, 500)
  listArchivedFamilies(@CurrentUser() user: AuthUser) {
    return this.familiesService.listArchivedFamilies(user.id);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Số cảnh báo và pin yếu theo từng gia đình (sheet chuyển nhóm)',
  })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        message: { type: 'string' },
        data: { type: 'array', items: familySummaryDataSchema },
      },
    },
  })
  @ApiStandardErrors(401, 429, 500)
  familySummaries(@CurrentUser() user: AuthUser) {
    return this.familiesService.familySummaries(user.id);
  }

  @Get('invitations/pending')
  @ApiOperation({ summary: 'Liệt kê lời mời đang chờ của user hiện tại' })
  @ApiQuery({ name: 'page', required: false, type: Number, minimum: 1 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 100,
  })
  @ApiResponse({
    status: 200,
    schema: paginatedSuccessSchema(pendingInvitationDataSchema),
  })
  @ApiStandardErrors(400, 401, 429, 500)
  listPendingInvitations(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(familyPaginationSchema))
    pagination: FamilyPaginationDto,
  ) {
    return this.familiesService.listPendingInvitations(user.id, pagination);
  }

  @Post('invitations/:invitationId/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Chấp nhận lời mời của user hiện tại' })
  @ApiParam({ name: 'invitationId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: familyMemberSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  acceptInvitation(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(invitationIdParamSchema))
    params: InvitationIdParam,
  ) {
    return this.familiesService.acceptInvitation(user.id, params.invitationId);
  }

  @Post('invitations/:invitationId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Từ chối lời mời của user hiện tại' })
  @ApiParam({ name: 'invitationId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: familyMemberSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  rejectInvitation(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(invitationIdParamSchema))
    params: InvitationIdParam,
  ) {
    return this.familiesService.rejectInvitation(user.id, params.invitationId);
  }

  @Get('join-preview')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Xem trước thông tin nhóm từ mã mời còn hạn trước khi xin vào',
  })
  @ApiQuery({ name: 'code', required: true, type: String })
  @ApiResponse({ status: 200, schema: joinPreviewSuccessSchema })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  getJoinPreview(
    @Query(new ZodValidationPipe(joinPreviewQuerySchema))
    query: JoinPreviewQueryDto,
  ) {
    return this.familiesService.getJoinPreview(query.code);
  }

  @Post('join')
  // Tighter than the global limit: slows down guessing of invite codes.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Gửi yêu cầu xin vào gia đình bằng mã mời còn hạn (chờ duyệt)',
  })
  @ApiBody({ schema: joinFamilyBodySchema })
  @ApiResponse({ status: 201, schema: createFamilySuccessSchema })
  @ApiStandardErrors(400, 401, 404, 409, 422, 429, 500)
  joinFamily(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(joinFamilySchema)) dto: JoinFamilyDto,
  ) {
    return this.familiesService.joinByCode(user.id, dto);
  }

  @Get(':familyId/presence')
  @ApiOperation({
    summary:
      'Lấy trạng thái hoạt động hiện tại của các thành viên trong gia đình',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'Danh sách trạng thái online/lastSeenAt',
  })
  @ApiStandardErrors(400, 401, 403, 404, 429, 500)
  getPresence(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.familiesService.getFamilyPresence(user.id, params.familyId);
  }

  @Get('join-requests/mine')
  @ApiOperation({
    summary: 'Xem danh sách yêu cầu xin vào nhóm của chính mình',
  })
  @ApiQuery({ name: 'page', required: false, type: Number, minimum: 1 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 100,
  })
  @ApiResponse({
    status: 200,
    schema: paginatedSuccessSchema(ownJoinRequestDataSchema),
  })
  @ApiStandardErrors(400, 401, 429, 500)
  listOwnJoinRequests(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(familyPaginationSchema))
    pagination: FamilyPaginationDto,
  ) {
    return this.familiesService.listOwnJoinRequests(user.id, pagination);
  }

  @Delete('join-requests/:memberId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Người xin hủy yêu cầu tham gia đang chờ duyệt' })
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Đã hủy yêu cầu; không có body' })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  async cancelJoinRequest(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(memberIdParamSchema)) params: MemberIdParam,
  ): Promise<void> {
    await this.familiesService.cancelJoinRequest(user.id, params.memberId);
  }

  @Get(':familyId/join-requests')
  @ApiOperation({
    summary: 'Chủ nhóm hoặc Quản lý chính thức xem danh sách yêu cầu xin vào',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number, minimum: 1 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 100,
  })
  @ApiResponse({
    status: 200,
    schema: paginatedSuccessSchema(joinRequestDataSchema),
  })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  listJoinRequests(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Query(new ZodValidationPipe(familyPaginationSchema))
    pagination: FamilyPaginationDto,
  ) {
    return this.familiesService.listJoinRequests(
      user.id,
      params.familyId,
      pagination,
    );
  }

  @Post(':familyId/join-requests/:memberId/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Chủ nhóm hoặc Quản lý chính thức chấp nhận yêu cầu xin vào',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiBody({ schema: approveJoinRequestBodySchema })
  @ApiResponse({ status: 200, schema: familyMemberSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  approveJoinRequest(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyMemberParamSchema))
    params: FamilyMemberParam,
    @Body(new ZodValidationPipe(approveJoinRequestSchema))
    dto: ApproveJoinRequestDto,
  ) {
    return this.familiesService.approveJoinRequest(
      user.id,
      params.familyId,
      params.memberId,
      dto,
    );
  }

  @Post(':familyId/join-requests/:memberId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { reason: { type: 'string', maxLength: 500 } },
    },
  })
  @ApiOperation({
    summary: 'Chủ nhóm hoặc Quản lý chính thức từ chối yêu cầu xin vào',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: familyMemberSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  rejectJoinRequest(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyMemberParamSchema))
    params: FamilyMemberParam,
    @Body(new ZodValidationPipe(rejectJoinRequestSchema))
    body: { reason?: string },
  ) {
    return this.familiesService.rejectJoinRequest(
      user.id,
      params.familyId,
      params.memberId,
      body.reason,
    );
  }

  @Get(':familyId/invitations')
  @ApiOperation({
    summary: 'Quản lý xem lời mời đang chờ đã gửi (kể cả đã hết hạn)',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiQuery({ name: 'page', required: false, type: Number, minimum: 1 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 100,
  })
  @ApiResponse({
    status: 200,
    schema: paginatedSuccessSchema(sentInvitationDataSchema),
  })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  listSentInvitations(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Query(new ZodValidationPipe(familyPaginationSchema))
    pagination: FamilyPaginationDto,
  ) {
    return this.familiesService.listSentInvitations(
      user.id,
      params.familyId,
      pagination,
    );
  }

  @Delete(':familyId/invitations/:invitationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Quản lý huỷ một lời mời đang chờ' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'invitationId', format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Đã huỷ; không có body' })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  async cancelInvitation(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyInvitationParamSchema))
    params: FamilyInvitationParam,
  ): Promise<void> {
    await this.familiesService.cancelInvitation(
      user.id,
      params.familyId,
      params.invitationId,
    );
  }

  @RestrictedFeature('family_invite')
  @Post(':familyId/invitations/:invitationId/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Quản lý gửi lại lời mời, tính lại hạn 7 ngày' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiParam({ name: 'invitationId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: sentInvitationSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  resendInvitation(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyInvitationParamSchema))
    params: FamilyInvitationParam,
  ) {
    return this.familiesService.resendInvitation(
      user.id,
      params.familyId,
      params.invitationId,
    );
  }

  @RestrictedFeature('family_invite')
  @Get(':familyId/invite-code')
  @ApiOperation({
    summary: 'Quản lý xem mã mời; tạo mã mới nếu chưa có hoặc đã hết hạn',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: inviteCodeSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  getInviteCode(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.familiesService.getInviteCode(user.id, params.familyId);
  }

  @RestrictedFeature('family_invite')
  @Post(':familyId/invite-code/regenerate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Quản lý tạo mã mời mới; mã cũ hết hiệu lực ngay' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: inviteCodeSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  regenerateInviteCode(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.familiesService.regenerateInviteCode(user.id, params.familyId);
  }

  @Post(':familyId/unarchive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Chủ nhóm khôi phục nhóm đã lưu trữ' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: familySuccessSchema })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  unarchiveFamily(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.familiesService.unarchiveFamily(user.id, params.familyId);
  }

  @Post(':familyId/primary')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Đặt làm gia đình chính của người gọi (bỏ chọn nhóm khác)',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: primaryFamilySuccessSchema })
  @ApiStandardErrors(400, 401, 403, 429, 500)
  setPrimaryFamily(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.familiesService.setPrimaryFamily(user.id, params.familyId);
  }

  @Post(':familyId/leave')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Tự rời gia đình (không áp dụng cho trẻ em và chủ sở hữu)',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Đã rời; không có body' })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  async leaveFamily(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ): Promise<void> {
    await this.familiesService.leaveFamily(user.id, params.familyId);
  }

  @Post(':familyId/transfer-ownership')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Chủ sở hữu chuyển quyền cho người lớn khác trong nhóm',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: transferOwnershipBodySchema })
  @ApiResponse({ status: 200, schema: familySuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  transferOwnership(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Body(new ZodValidationPipe(transferOwnershipSchema))
    dto: TransferOwnershipDto,
  ) {
    return this.familiesService.transferOwnership(
      user.id,
      params.familyId,
      dto,
    );
  }

  @RestrictedFeature('family_invite')
  @Post(':familyId/invitations')
  @ApiOperation({
    summary: 'Quản lý gửi lời mời bằng email hoặc số điện thoại',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: createInvitationBodySchema })
  @ApiResponse({ status: 201, schema: familyMemberSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  createInvitation(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Body(new ZodValidationPipe(createInvitationSchema))
    dto: CreateInvitationDto,
  ) {
    return this.familiesService.createInvitation(user.id, params.familyId, dto);
  }

  @Get(':familyId')
  @ApiOperation({ summary: 'Lấy chi tiết gia đình được phép truy cập' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 200, schema: familySuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 429, 500)
  getFamily(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ) {
    return this.familiesService.getFamily(user.id, params.familyId);
  }

  @Patch(':familyId')
  @ApiOperation({ summary: 'Quản lý cập nhật thông tin gia đình' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: updateFamilyBodySchema })
  @ApiResponse({ status: 200, schema: familySuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  updateFamily(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
    @Body(new ZodValidationPipe(updateFamilySchema)) dto: UpdateFamilyDto,
  ) {
    return this.familiesService.updateFamily(user.id, params.familyId, dto);
  }

  @Delete(':familyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Lưu trữ gia đình (không xóa vật lý)' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Đã lưu trữ; không có body' })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  async archiveFamily(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyIdParamSchema)) params: FamilyIdParam,
  ): Promise<void> {
    await this.familiesService.archiveFamily(user.id, params.familyId);
  }
}
