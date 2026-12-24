export const EARTH_RADIUS_METERS = 6_371_000;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

export function haversineDistanceMeters(
  latitudeA: number,
  longitudeA: number,
  latitudeB: number,
  longitudeB: number,
): number {
  const latitudeDelta = toRadians(latitudeB - latitudeA);
  const longitudeDelta = toRadians(longitudeB - longitudeA);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(latitudeA)) *
      Math.cos(toRadians(latitudeB)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Keep noisy fixes near the boundary from alternating enter and exit. */
export function transitionRadius(
  radius: number,
  accuracy: number | null | undefined,
  inside: boolean | undefined,
) {
  if (inside === undefined) return radius;
  const buffer = Math.min(radius * 0.2, Math.max(0, accuracy ?? 0));
  return inside ? radius + buffer : radius - buffer;
}

export function isPointInsideCircularGeofence(
  pointLatitude: number,
  pointLongitude: number,
  centerLatitude: number,
  centerLongitude: number,
  radiusMeters: number,
): boolean {
  return (
    haversineDistanceMeters(
      pointLatitude,
      pointLongitude,
      centerLatitude,
      centerLongitude,
    ) <= radiusMeters
  );
}
