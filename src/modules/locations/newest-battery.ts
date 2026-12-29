export interface DeviceBattery {
  batteryLevel: number | null;
  batteryRecordedAt: Date | null;
}

/** What [newestBattery] needs from a `current_locations` row. */
export const currentBatterySelect = {
  batteryLevel: true,
  recordedAt: true,
  device: { select: { batteryLevel: true, batteryRecordedAt: true } },
} as const;

/**
 * The battery to show with a position. A phone also reports its battery
 * without moving (heartbeat), so its own newer reading wins over the one
 * that came with the position.
 */
export function newestBattery(
  fix: { batteryLevel: number | null; recordedAt: Date },
  device?: DeviceBattery | null,
): number | null {
  if (device?.batteryLevel == null) return fix.batteryLevel;
  if (fix.batteryLevel === null) return device.batteryLevel;
  return device.batteryRecordedAt && device.batteryRecordedAt >= fix.recordedAt
    ? device.batteryLevel
    : fix.batteryLevel;
}
