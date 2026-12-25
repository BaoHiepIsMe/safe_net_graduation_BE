import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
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
  announcementBody,
  type AnnouncementDto,
  announcementEditBody,
  type AnnouncementEditDto,
  announcementsQuery,
  type AnnouncementsQuery,
  announcementSubmitBody,
  type AnnouncementSubmitDto,
} from './admin-announcements.schemas';
import { AdminAnnouncementsService } from './admin-announcements.service';

const announcementRef = zod(refSchema('TB'));

@ApiTags('Admin: announcements')
@Controller('admin/announcements')
export class AdminAnnouncementsController {
  constructor(private readonly announcements: AdminAnnouncementsService) {}

  @AdminRoute('announcements.read')
  @Get()
  @ApiOperation({ summary: 'Nháp, đã hẹn và lịch sử phát hành' })
  @ApiZodQuery(announcementsQuery)
  list(
    @Actor() actor: AdminActor,
    @Query(zod(announcementsQuery)) query: AnnouncementsQuery,
  ) {
    return this.announcements.list(actor, query);
  }

  @AdminRoute('announcements.write')
  @Post()
  @ApiOperation({ summary: 'Tạo bản nháp' })
  @ApiZodBody(announcementBody)
  create(
    @Actor() actor: AdminActor,
    @Body(zod(announcementBody)) dto: AnnouncementDto,
  ) {
    return this.announcements.create(actor, dto);
  }

  @AdminRoute('announcements.read')
  @Get(':ref')
  @ApiOperation({ summary: 'Nội dung và kết quả gửi, chỉ tổng số' })
  read(@Actor() actor: AdminActor, @Param('ref', announcementRef) ref: string) {
    return this.announcements.read(actor, ref);
  }

  @AdminRoute('announcements.write')
  @Put(':ref')
  @ApiOperation({ summary: 'Sửa bản nháp chưa gửi duyệt' })
  @ApiZodBody(announcementEditBody)
  edit(
    @Actor() actor: AdminActor,
    @Param('ref', announcementRef) ref: string,
    @Body(zod(announcementEditBody)) dto: AnnouncementEditDto,
  ) {
    return this.announcements.edit(actor, ref, dto);
  }

  @AdminRoute('announcements.write', { stepUp: true })
  @Post(':ref/submit')
  @ApiOperation({ summary: 'Gửi một Super Admin khác duyệt' })
  @ApiZodBody(announcementSubmitBody)
  submit(
    @Actor() actor: AdminActor,
    @Param('ref', announcementRef) ref: string,
    @Body(zod(announcementSubmitBody)) dto: AnnouncementSubmitDto,
  ) {
    return this.announcements.submit(actor, ref, dto);
  }

  @AdminRoute('announcements.write')
  @Post(':ref/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Hủy trước khi bắt đầu gửi' })
  cancel(
    @Actor() actor: AdminActor,
    @Param('ref', announcementRef) ref: string,
  ) {
    return this.announcements.cancel(actor, ref);
  }
}
