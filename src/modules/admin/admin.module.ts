import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CryptoModule } from '../../common/crypto/crypto.module';
import {
  AdminAuditController,
  AdminAuditService,
} from './audit/admin-audit.controller';
import { AdminAuthController } from './auth/admin-auth.controller';
import { AdminAuthService } from './auth/admin-auth.service';
import { AdminIdentityService } from './auth/admin-identity.service';
import { AdminSessionsRepository } from './auth/admin-sessions.repository';
import { AdminMeController, AdminMeService } from './auth/admin-me.controller';
import { AdminDb } from './core/admin-db.service';
import { AdminGuard } from './core/admin.guard';

/** The staff portal's API, under /admin. See docs/admin-portal.md. */
@Module({
  imports: [CryptoModule],
  controllers: [AdminAuthController, AdminMeController, AdminAuditController],
  providers: [
    AdminDb,
    AdminAuthService,
    AdminMeService,
    AdminIdentityService,
    AdminSessionsRepository,
    AdminAuditService,
    // Runs after the app's own guards, which AppModule registers first.
    { provide: APP_GUARD, useClass: AdminGuard },
  ],
  exports: [AdminDb],
})
export class AdminModule {}
