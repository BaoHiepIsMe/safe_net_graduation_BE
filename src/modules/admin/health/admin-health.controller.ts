import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  Actor,
  type AdminActor,
  AdminRoute,
} from '../core/admin-route.decorator';
import { AdminHealthService } from './admin-health.service';

@ApiTags('Admin: health')
@Controller('admin/health')
export class AdminHealthController {
  constructor(private readonly health: AdminHealthService) {}

  @AdminRoute('health.read')
  @Get()
  @ApiOperation({ summary: 'Tình trạng hệ thống, chỉ số tổng hợp' })
  read(@Actor() actor: AdminActor) {
    return this.health.read(actor);
  }
}
