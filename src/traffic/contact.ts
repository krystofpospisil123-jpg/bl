// Car-to-car contact on the ground plane: do two car boxes (turned rectangles) touch?
export interface CarBox {
  position: { x: number; y: number; z: number };
  yaw: number;
}

const HALF_W = 0.92, HALF_L = 2.32;

/** True when the boxes overlap or are closer than about `gap` metres (separating axis test). */
export function carsTouch(a: CarBox, b: CarBox, gap = 0.25): boolean {
  if (Math.abs(a.position.y - b.position.y) > 1.8) return false; // e.g. on a bridge above
  const dx = b.position.x - a.position.x, dz = b.position.z - a.position.z;
  if (dx * dx + dz * dz > 36) return false;
  const turn = b.yaw - a.yaw, c = Math.abs(Math.cos(turn)), s = Math.abs(Math.sin(turn));
  for (const { yaw } of [a, b]) {
    const fwd = Math.abs(dx * Math.sin(yaw) + dz * Math.cos(yaw)), side = Math.abs(dx * Math.cos(yaw) - dz * Math.sin(yaw));
    if (fwd > HALF_L + HALF_L * c + HALF_W * s + gap || side > HALF_W + HALF_W * c + HALF_L * s + gap) return false;
  }
  return true;
}
