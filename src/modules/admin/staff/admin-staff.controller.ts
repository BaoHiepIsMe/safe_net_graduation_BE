import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiZodBody,
  ApiZodQuery,
  refSchema,
  zod,
} from '../../../common/swagger/zod-body';
import {
  Actor,
  type AdminActor,
  AdminRoute,
} from '../core/admin-route.decorator';
import {
  changeRoleBody,
  type ChangeRoleDto,
  disableStaffBody,
  type DisableStaffDto,
  inviteStaffBody,
  type InviteStaffDto,
  restoreStaffBody,
  type RestoreStaffDto,
  staffQuery,
  type StaffQuery,
} from './admin-staff.schemas';
import { AdminStaffService } from './admin-staff.service';

const staffCode = zod(refSchema('NV'));

@ApiTags('Admin: staff')
@Controller('admin/staff')
export class AdminStaffController {
  constructor(private readonly staff: AdminStaffService) {}

  @AdminRoute('staff.read')
  @Get()
  @ApiOperation({ summary: 'Nhân viên, vai trò và lời mời' })
  @ApiZodQuery(staffQuery)
  list(@Actor() actor: AdminActor, @Query(zod(staffQuery)) query: StaffQuery) {
    return this.staff.list(actor, query);
  }

  @AdminRoute('staff.read')
  @Get('roles')
  @ApiOperation({ summary: 'Quyền cố định của từng vai trò' })
  roles(@Actor() actor: AdminActor) {
    return this.staff.roles(actor);
  }

  @AdminRoute('staff.propose', { stepUp: true })
  @Post('invites')
  @ApiOperation({ summary: 'Đề xuất mời một nhân viên' })
  @ApiZodBody(inviteStaffBody)
  invite(
    @Actor() actor: AdminActor,
    @Body(zod(inviteStaffBody)) dto: InviteStaffDto,
  ) {
    return this.staff.invite(actor, dto);
  }

  @AdminRoute('staff.read')
  @Get(':code')
  @ApiOperation({ summary: 'Một nhân viên' })
  read(@Actor() actor: AdminActor, @Param('code', staffCode) code: string) {
    return this.staff.read(actor, code);
  }

  @AdminRoute('staff.propose', { stepUp: true })
  @Post(':code/role')
  @ApiOperation({ summary: 'Đề xuất đổi vai trò' })
  @ApiZodBody(changeRoleBody)
  changeRole(
    @Actor() actor: AdminActor,
    @Param('code', staffCode) code: string,
    @Body(zod(changeRoleBody)) dto: ChangeRoleDto,
  ) {
    return this.staff.changeRole(actor, code, dto);
  }

  @AdminRoute('staff.propose', { stepUp: true })
  @Post(':code/disable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Vô hiệu ngay; với Super Admin thì tạo đề xuất',
  })
  @ApiZodBody(disableStaffBody)
  disable(
    @Actor() actor: AdminActor,
    @Param('code', staffCode) code: string,
    @Body(zod(disableStaffBody)) dto: DisableStaffDto,
  ) {
    return this.staff.disable(actor, code, dto);
  }

  @AdminRoute('staff.propose', { stepUp: true })
  @Post(':code/restore')
  @ApiOperation({ summary: 'Đề xuất khôi phục nhân viên đã vô hiệu' })
  @ApiZodBody(restoreStaffBody)
  restore(
    @Actor() actor: AdminActor,
    @Param('code', staffCode) code: string,
    @Body(zod(restoreStaffBody)) dto: RestoreStaffDto,
  ) {
    return this.staff.restore(actor, code, dto);
  }

  @AdminRoute('staff.propose', { stepUp: true })
  @Post(':code/resend-invite')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Gửi liên kết mới tới địa chỉ đã được duyệt' })
  resendInvite(
    @Actor() actor: AdminActor,
    @Param('code', staffCode) code: string,
  ) {
    return this.staff.resendInvite(actor, code);
  }
}
