export const ACTIVE_STATUS = 'active';
/** `profiles.account_status` besides 'active', the only one with access. */
export const PENDING_DELETION_STATUS = 'pending_deletion';
export const DELETED_STATUS = 'deleted';
/**
 * The profile the signup trigger makes for an admin portal identity. It is
 * not 'active', so staff cannot use the app's API, sockets or sign-in, and
 * user counts leave them out.
 */
export const STAFF_STATUS = 'staff';
