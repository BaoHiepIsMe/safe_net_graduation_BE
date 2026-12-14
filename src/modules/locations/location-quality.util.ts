export const MAX_PROJECTION_ACCURACY_METERS = 50;
export const MAX_TELEPORT_SPEED_MPS = 60;
export const TELEPORT_WINDOW_SECONDS = 120;

const EARTH_RADIUS_METERS = 6_371_000;

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface PointForQualityCheck {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  recordedAt: Date;
}

export function isAcceptableForProjection(
  prev: PointForQualityCheck | null,
  next: PointForQualityCheck,
): boolean {
  if (
    next.accuracy != null &&
    next.accuracy > MAX_PROJECTION_ACCURACY_METERS
  ) {
    return false;
  }
  if (!prev) return true;
  const dtSeconds = (next.recordedAt.getTime() - prev.recordedAt.getTime()) / 1000;
  if (dtSeconds <= 0 || dtSeconds >= TELEPORT_WINDOW_SECONDS) {
    return true;
  }
  const distance = haversineMeters(
    prev.latitude,
    prev.longitude,
    next.latitude,
    next.longitude,
  );
  const tolerance = (prev.accuracy ?? 20) + (next.accuracy ?? 20);
  const effectiveSpeed = Math.max(0, distance - tolerance) / dtSeconds;
  return effectiveSpeed <= MAX_TELEPORT_SPEED_MPS;
}
