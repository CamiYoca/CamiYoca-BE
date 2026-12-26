export interface Point { lat: number; lng: number }
export interface Arena extends Point { radius: number }

const radians = Math.PI / 180;
const earth = 6_371_000;

export function distance(a: Point, b: Point): number {
  const halfChord = Math.sin((a.lat - b.lat) * radians / 2) ** 2
    + Math.cos(a.lat * radians) * Math.cos(b.lat * radians)
      * Math.sin((a.lng - b.lng) * radians / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(halfChord)));
}

/**
 * Bounded GPS error tolerance derived from reported device accuracy (meters).
 * Omitted/zero accuracy yields 0 m (exact check); reported accuracy is clamped
 * per device so spoofing huge values cannot bypass proximity checks.
 */
export function gpsTolerance(a: { accuracy?: number }, b?: { accuracy?: number }): number {
  const accA = Math.min(Math.max(a.accuracy ?? 0, 0), 10);
  if (!b) return Math.min(4, accA * 0.65);
  const accB = Math.min(Math.max(b.accuracy ?? 0, 0), 10);
  return Math.min(6, Math.hypot(accA, accB) * 0.65);
}

export function zoneGrace(pos: { accuracy?: number }): number {
  const acc = Math.min(Math.max(pos.accuracy ?? 0, 0), 10);
  return Math.min(4, acc * 0.5);
}

// Map artwork offsets in pixels (148 px = selected radius) onto the earth.
function offset(origin: Arena, x: number, y: number): Point {
  const angle = Math.atan2(x, -y);
  const arc = Math.hypot(x, y) / 148 * origin.radius / earth;
  const lat = origin.lat * radians;
  const dest = Math.asin(Math.sin(lat) * Math.cos(arc)
    + Math.cos(lat) * Math.sin(arc) * Math.cos(angle));
  const shift = Math.atan2(Math.sin(angle) * Math.sin(arc) * Math.cos(lat),
    Math.cos(arc) - Math.sin(lat) * Math.sin(dest));
  return { lat: dest / radians, lng: (origin.lng + shift / radians + 540) % 360 - 180 };
}

const pins = [
  [132, 312], [256, 460], [207, 343], [145, 445], [266, 345],
  [192, 477], [120, 387], [248, 310], [180, 395], [230, 410],
] as const;

export function missionPin(origin: Arena, missionId: number) {
  const [x, y] = pins[missionId - 1]!;
  return { missionId, ...offset(origin, x - 195, y - 389) };
}

export function zoneAt(origin: Arena, mode: string, huntElapsed: number) {
  const { lat, lng, radius } = origin;
  // Continuous transitions, with stationary intervals between contractions.
  const progress = (start: number) => Math.max(0, Math.min(1, (huntElapsed - start) / 30_000));
  const first = progress(180_000);
  const last = progress(360_000);
  if (mode === 'battle') {
    const ratio = (first + last) / 2;
    return {
      ...offset(origin, 12 * ratio, 12 * ratio),
      radius: radius * (1 - 0.42 * ratio),
      moving: first % 1 !== 0 || last % 1 !== 0,
    };
  }
  if (mode === 'closing') {
    return {
      lat, lng, radius: radius * (1 - 0.2 * (first + last)),
      moving: first % 1 !== 0 || last % 1 !== 0,
    };
  }
  return { lat, lng, radius, moving: false };
}
