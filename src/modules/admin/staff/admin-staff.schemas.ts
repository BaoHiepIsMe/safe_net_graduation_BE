import { z } from 'zod';
import { characters, cleanText } from '../../../common/text/sensitive-text';
import { pageQuery } from '../../../common/swagger/zod-body';
import { ADMIN_ROLES } from '../core/admin-permissions';

const clientRequestId = z.uuid();

export const staffQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(['invited', 'active', 'disabled']).optional(),
  role: z.enum(ADMIN_ROLES).optional(),
});
export type StaffQuery = z.infer<typeof staffQuery>;

export const inviteStaffBody = z.strictObject({
  clientRequestId,
  email: z.string().trim().toLowerCase().pipe(z.email().max(150)),
  displayName: z
    .string()
    .max(320)
    .transform((text) => cleanText(text).replace(/\s+/g, ' '))
    .refine((name) => characters(name) >= 2 && characters(name) <= 80, {
      message: 'Tên dài từ 2 đến 80 ký tự',
    }),
  role: z.enum(ADMIN_ROLES),
});
export type InviteStaffDto = z.infer<typeof inviteStaffBody>;

export const changeRoleBody = z.strictObject({
  clientRequestId,
  role: z.enum(ADMIN_ROLES),
});
export type ChangeRoleDto = z.infer<typeof changeRoleBody>;

export const disableStaffBody = z.strictObject({
  clientRequestId,
  reasonCode: z.enum(['left', 'duties_changed', 'security_concern']),
});
export type DisableStaffDto = z.infer<typeof disableStaffBody>;

export const restoreStaffBody = z.strictObject({ clientRequestId });
export type RestoreStaffDto = z.infer<typeof restoreStaffBody>;
