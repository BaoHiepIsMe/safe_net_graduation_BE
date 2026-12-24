import { Injectable } from '@nestjs/common';
import { PENDING_DELETION_STATUS } from '../../common/constants/account-status';
import { isEffectiveCareRecipient } from '../../common/utils/age.util';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  UpdateBiometricSettingsDto,
  UpdateProfileDto,
  UpdateUserSettingsDto,
} from './dto/profile.dto';

const profileSelect = {
  id: true,
  fullName: true,
  avatarUrl: true,
  dateOfBirth: true,
  gender: true,
  uiMode: true,
  phoneNumber: true,
  accountStatus: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class ProfilesRepository {
  constructor(private readonly prisma: PrismaService) {}

  findProfileById(userId: string) {
    return this.prisma.profile.findUnique({
      where: { id: userId },
      select: profileSelect,
    });
  }

  findProfileByPhoneNumber(phoneNumber: string) {
    return this.prisma.profile.findUnique({
      where: { phoneNumber },
      select: { id: true },
    });
  }

  async markPasswordChanged(userId: string) {
    await this.prisma.profile.update({
      where: { id: userId },
      data: { passwordChangedAt: new Date() },
      select: { id: true },
    });
  }

  /** Reopens an account whose 30-day deletion wait has not run out. */
  async cancelDeletion(userId: string, now: Date) {
    const { count } = await this.prisma.profile.updateMany({
      where: {
        id: userId,
        accountStatus: PENDING_DELETION_STATUS,
        deletionDueAt: { gt: now },
      },
      data: {
        accountStatus: 'active',
        deletionRequestedAt: null,
        deletionDueAt: null,
        deletionReason: null,
        updatedAt: now,
      },
    });
    return count > 0;
  }

  updateProfile(userId: string, dto: UpdateProfileDto) {
    return this.prisma.profile.update({
      where: { id: userId },
      data: {
        fullName: dto.fullName,
        avatarUrl: dto.avatarUrl,
        dateOfBirth:
          dto.dateOfBirth === undefined || dto.dateOfBirth === null
            ? dto.dateOfBirth
            : new Date(`${dto.dateOfBirth}T00:00:00.000Z`),
        gender: dto.gender,
        uiMode: dto.uiMode,
      },
      select: profileSelect,
    });
  }

  async managesFamily(userId: string) {
    return !!(await this.prisma.familyMember.findFirst({
      where: {
        userId,
        status: 'accepted',
        canManageCare: true,
        family: { status: 'active' },
      },
      select: { id: true },
    }));
  }

  async hasActiveCareRecipientMembership(userId: string): Promise<boolean> {
    const memberships = await this.prisma.familyMember.findMany({
      where: {
        userId,
        status: 'accepted',
        family: { status: 'active' },
      },
      select: {
        isCareRecipient: true,
        profile: { select: { dateOfBirth: true } },
      },
    });
    return memberships.some((membership) =>
      isEffectiveCareRecipient({
        isCareRecipient: membership.isCareRecipient,
        dateOfBirth: membership.profile?.dateOfBirth,
      }),
    );
  }

  findSettingsByUserId(userId: string) {
    return this.prisma.userSetting.findUnique({ where: { userId } });
  }

  updateSettings(userId: string, dto: UpdateUserSettingsDto) {
    // theme is the source of truth; darkMode is derived from it (design D1).
    const theme =
      dto.theme ??
      (dto.darkMode === undefined
        ? undefined
        : dto.darkMode
          ? 'dark'
          : 'light');
    const data = {
      language: dto.language,
      pushNotificationsEnabled: dto.pushNotificationsEnabled,
      smsNotificationsEnabled: dto.smsNotificationsEnabled,
      emailNotificationsEnabled: dto.emailNotificationsEnabled,
      locationSharingEnabled: dto.locationSharingEnabled,
      sharingMode: dto.sharingMode,
      locationVisibility: dto.locationVisibility,
      notifyOnZoneExit: dto.notifyOnZoneExit,
      notifyOnSignalLost: dto.notifyOnSignalLost,
      theme,
      darkMode: theme === undefined ? undefined : theme === 'dark',
      quietHoursStart: this.toDatabaseTime(dto.quietHoursStart),
      quietHoursEnd: this.toDatabaseTime(dto.quietHoursEnd),
      mutedPushCategories: dto.mutedPushCategories,
    };

    return this.prisma.userSetting.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  }

  findBiometricSettingsByUserId(userId: string) {
    return this.prisma.biometricSetting.findUnique({ where: { userId } });
  }

  updateBiometricSettings(userId: string, dto: UpdateBiometricSettingsDto) {
    const data = {
      biometricEnabled: dto.biometricEnabled,
      biometricType: dto.biometricEnabled ? dto.biometricType : 'none',
    };

    return this.prisma.biometricSetting.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  }

  private toDatabaseTime(value: string | null | undefined) {
    if (value === undefined || value === null) return value;
    const normalized = value.length === 5 ? `${value}:00` : value;
    return new Date(`1970-01-01T${normalized}.000Z`);
  }
}
