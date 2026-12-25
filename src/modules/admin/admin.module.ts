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
import { NotificationsModule } from '../notifications/notifications.module';
import { SupportTicketsModule } from '../support-tickets/support-tickets.module';
import {
  AdminAccountsController,
  AdminAccountsService,
  AdminDeletionRequestsController,
} from './accounts/admin-accounts.controller';
import {
  AdminDashboardController,
  AdminDashboardService,
} from './dashboard/admin-dashboard.controller';
import {
  AdminRatingsController,
  AdminRatingsService,
} from './ratings/admin-ratings.controller';
import { AdminApprovalsController } from './approvals/admin-approvals.controller';
import { AdminApprovalsService } from './approvals/admin-approvals.service';
import { AdminRestrictionsService } from './security/admin-restrictions.service';
import {
  AdminRestrictionsController,
  AdminSecurityController,
} from './security/admin-security.controller';
import { AdminSecurityService } from './security/admin-security.service';
import { RestrictionNoticesService } from './security/restriction-notices.service';
import { AdminTicketsController } from './tickets/admin-tickets.controller';
import { AdminTicketsService } from './tickets/admin-tickets.service';
import { AdminWorkerService } from './worker/admin-worker.service';
import { AdminDb } from './core/admin-db.service';
import { AdminGuard } from './core/admin.guard';

/** The staff portal's API, under /admin. See docs/admin-portal.md. */
@Module({
  imports: [CryptoModule, NotificationsModule, SupportTicketsModule],
  controllers: [
    AdminAuthController,
    AdminMeController,
    AdminAuditController,
    AdminDashboardController,
    AdminAccountsController,
    AdminDeletionRequestsController,
    AdminTicketsController,
    AdminRatingsController,
    AdminSecurityController,
    AdminRestrictionsController,
    AdminApprovalsController,
  ],
  providers: [
    AdminDb,
    AdminAuthService,
    AdminMeService,
    AdminIdentityService,
    AdminSessionsRepository,
    AdminAuditService,
    AdminDashboardService,
    AdminAccountsService,
    AdminTicketsService,
    AdminRatingsService,
    AdminSecurityService,
    AdminRestrictionsService,
    AdminApprovalsService,
    RestrictionNoticesService,
    AdminWorkerService,
    // Runs after the app's own guards, which AppModule registers first.
    { provide: APP_GUARD, useClass: AdminGuard },
  ],
  exports: [AdminDb],
})
export class AdminModule {}
