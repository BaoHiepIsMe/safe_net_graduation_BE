import { z } from 'zod';
import { DECLARABLE_CODES } from '../kinship/kinship.codes';

export const KIN_LINK_KINDS = [
  'parent',
  'spouse',
  'sibling',
  'declared',
] as const;

/**
 * One kinship link between two members. Fields that belong to another kind
 * are refused, so a link never carries a stray variant or order.
 */
export const kinLinkBodySchema = z
  .object({
    fromMemberId: z.string().uuid(),
    toMemberId: z.string().uuid(),
    kind: z.enum(KIN_LINK_KINDS),
    note: z.string().trim().max(500).nullable().optional(),
    variant: z.enum(['birth', 'step', 'adoptive']).optional(),
    spouseStatus: z.enum(['current', 'former']).optional(),
    olderMemberId: z.string().uuid().nullable().optional(),
    halfSibling: z.boolean().optional(),
    declaredCode: z.enum(DECLARABLE_CODES).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (value.fromMemberId === value.toMemberId) {
      issue('toMemberId', 'Không thể liên kết một người với chính mình');
    }
    if (value.variant !== undefined && value.kind !== 'parent') {
      issue('variant', 'Chỉ dùng cho quan hệ cha/mẹ');
    }
    if (value.spouseStatus !== undefined && value.kind !== 'spouse') {
      issue('spouseStatus', 'Chỉ dùng cho quan hệ vợ chồng');
    }
    if (value.kind !== 'sibling') {
      if (value.olderMemberId) {
        issue('olderMemberId', 'Chỉ dùng cho quan hệ anh chị em');
      }
      if (value.halfSibling !== undefined) {
        issue('halfSibling', 'Chỉ dùng cho quan hệ anh chị em');
      }
    } else if (
      value.olderMemberId &&
      value.olderMemberId !== value.fromMemberId &&
      value.olderMemberId !== value.toMemberId
    ) {
      issue('olderMemberId', 'Người lớn hơn phải là một trong hai người');
    }
    if ((value.kind === 'declared') !== (value.declaredCode !== undefined)) {
      issue('declaredCode', 'Bắt buộc với quan hệ khai báo, và chỉ với nó');
    }
  });

export const kinLinkParamSchema = z
  .object({ familyId: z.string().uuid(), linkId: z.string().uuid() })
  .strict();

export type KinLinkBody = z.infer<typeof kinLinkBodySchema>;
export type KinLinkParam = z.infer<typeof kinLinkParamSchema>;

/**
 * "The new person is [relation] of [memberId]", sent with an invitation, a
 * join request or an approval (docs/family_kinship_plan.md, section 8). The
 * new person has no membership yet when the form is filled, so the link is
 * described from their side. Without [memberId] the anchor is the owner.
 */
export const kinLinkSpecSchema = z
  .object({
    memberId: z.string().uuid().optional(),
    relation: z.enum([
      'parent',
      'child',
      'spouse',
      'sibling',
      'declared',
      'grandchild',
    ]),
    note: z.string().trim().max(500).nullable().optional(),
    /** Grandchild only: through the member's son (nội) or daughter (ngoại). */
    side: z.enum(['paternal', 'maternal']).optional(),
    variant: z.enum(['birth', 'step', 'adoptive']).optional(),
    older: z.enum(['new', 'member']).nullable().optional(),
    declaredCode: z.enum(DECLARABLE_CODES).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (
      value.variant !== undefined &&
      value.relation !== 'parent' &&
      value.relation !== 'child'
    ) {
      issue('variant', 'Chỉ dùng cho quan hệ cha mẹ - con');
    }
    if (value.older != null && value.relation !== 'sibling') {
      issue('older', 'Chỉ dùng cho quan hệ anh chị em');
    }
    if ((value.relation === 'grandchild') !== (value.side !== undefined)) {
      issue('side', 'Bắt buộc với quan hệ cháu, và chỉ với nó');
    }
    if (
      (value.relation === 'declared') !==
      (value.declaredCode !== undefined)
    ) {
      issue('declaredCode', 'Bắt buộc với quan hệ khai báo, và chỉ với nó');
    }
  });

export type KinLinkSpec = z.infer<typeof kinLinkSpecSchema>;

export const kinLinkPreviewNewSchema = z
  .object({
    kinLink: kinLinkSpecSchema,
    /** A join request being approved: its gender and age shape the words. */
    candidateMemberId: z.string().uuid().optional(),
  })
  .strict();

export type KinLinkPreviewNewBody = z.infer<typeof kinLinkPreviewNewSchema>;

/**
 * A link told the way the forms ask it: "[memberId] is [kinLink.relation]
 * of [kinLink.memberId]" (the owner when left out). With [replacesLinkId]
 * it is a new version of that link between the same two people.
 */
export const kinLinkFromSpecSchema = z
  .object({
    memberId: z.string().uuid(),
    kinLink: kinLinkSpecSchema,
    replacesLinkId: z.string().uuid().optional(),
  })
  .strict();

export type KinLinkFromSpecBody = z.infer<typeof kinLinkFromSpecSchema>;
