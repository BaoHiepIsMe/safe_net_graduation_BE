import type { Camera, CameraServicePulse } from '../../generated/prisma/client';

export const SILENT_MS = 120_000;
export function isSilent(last: number, now: number) {
  return now - last >= SILENT_MS;
}

export type MonitoringState =
  | 'checking'
  | 'disabled'
  | 'protecting'
  | 'camera_offline'
  | 'gateway_down'
  | 'ai_down';
type Device = Pick<
  Camera,
  | 'id'
  | 'connectionStatus'
  | 'fallDetectionEnabled'
  | 'familyAlertsEnabled'
  | 'monitoringStatus'
  | 'monitoringSince'
  | 'monitoringEventId'
  | 'lastOnlineAt'
>;

export function interrupted(status: string | null) {
  return (
    status === 'gateway_down' ||
    status === 'camera_offline' ||
    status === 'ai_down'
  );
}

export type SilentSince = Partial<Record<'gateway' | 'ai', Date>>;

export function inventory(
  pulses: CameraServicePulse[],
  silent: SilentSince = {},
) {
  const byService = (service: 'gateway' | 'ai') => {
    const beat = pulses.find((p) => p.service === service);
    // A worker that never started has no database row. The service watchdog
    // distinguishes that from an older worker sending only totals.
    const at = beat?.heardAt ?? silent[service];
    return at && { at, active: new Set(beat?.activeCameraIds ?? []) };
  };
  return { gateway: byService('gateway'), ai: byService('ai') };
}

// No incident for legacy workers which have never sent a per-camera inventory.
// Do not let an old heartbeat override a later explicit disconnect/reconnection.
export function evaluateMonitoring(
  camera: Device,
  pulses: ReturnType<typeof inventory>,
  now: Date,
) {
  const { gateway, ai } = pulses;
  const expired = (at: Date) => isSilent(at.getTime(), now.getTime());
  let status: MonitoringState;
  let since = now;
  if (gateway && expired(gateway.at)) {
    status = 'gateway_down';
    since = gateway.at;
  } else if (camera.connectionStatus === 'offline') {
    status = 'camera_offline';
  } else if (
    !gateway ||
    (camera.lastOnlineAt && gateway.at < camera.lastOnlineAt)
  ) {
    status = 'checking';
  } else if (!gateway.active.has(camera.id)) {
    status = 'camera_offline';
  } else if (!camera.fallDetectionEnabled) {
    status = 'disabled';
  } else if (!ai) {
    status = 'checking';
  } else if (expired(ai.at)) {
    status = 'ai_down';
    since = ai.at;
  } else if (
    !ai.active.has(camera.id) ||
    (camera.lastOnlineAt && ai.at < camera.lastOnlineAt)
  ) {
    status = 'ai_down';
  } else {
    status = 'protecting';
  }
  const enabled = camera.fallDetectionEnabled && camera.familyAlertsEnabled;
  // A single interruption can change cause before the stream recovers.
  const open =
    interrupted(camera.monitoringStatus) && !!camera.monitoringEventId;
  if (status === 'checking' && open && enabled) return null;
  if (
    interrupted(status) &&
    interrupted(camera.monitoringStatus) &&
    camera.monitoringSince
  ) {
    since = camera.monitoringSince < since ? camera.monitoringSince : since;
  }
  const notify =
    enabled &&
    (interrupted(status)
      ? !open && expired(since)
      : status === 'protecting' && open);
  if (!notify && status === camera.monitoringStatus) return null;
  return {
    status,
    since,
    notify,
    keepIncident: enabled && open && interrupted(status),
  };
}
