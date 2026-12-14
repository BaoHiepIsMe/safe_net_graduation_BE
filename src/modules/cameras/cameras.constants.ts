export const CAMERA_DEFAULT_LIMIT = 20;
export const CAMERA_MAX_LIMIT = 100;

/**
 * Pushed to every accepted family member after a camera is added, changed
 * or turned off. Carries ids only, never connection details.
 */
export const CAMERA_UPDATED_EVENT = 'camera.updated';

/** How a camera reaches SafeNet: manual stream address, or the gateway. */
export const CAMERA_VENDORS = ['generic', 'dahua'] as const;
export type CameraVendor = (typeof CAMERA_VENDORS)[number];

/** A camera watches at most this many family members. */
export const CAMERA_MAX_MONITORED_MEMBERS = 5;

/** How long a new device id waits for the camera's first registration. */
export const CAMERA_PAIRING_TTL_MS = 30 * 60 * 1000;

/** Lifetime of a token that lets one user watch one camera stream. */
export const CAMERA_VIEW_TOKEN_TTL_SECONDS = 15 * 60;

/** Gateway connection states reported for a `dahua` camera. */
export const CAMERA_CONNECTION_STATUSES = [
  'pending',
  'online',
  'offline',
] as const;

/** User the gateway publishes streams with at the media server. */
export const CAMERA_GATEWAY_MEDIA_USER = 'gateway';
