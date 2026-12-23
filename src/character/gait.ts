// Walking and running worked out from the feet: a planted foot stays where it is while the body
// moves over it (heel first, then flat, then rolling off the toes); hips and knees follow by
// inverse kinematics. Pelvis, chest, arms and head move with the step like a real person's.
import type { Pose } from './HumanRig.ts';

/** Leg of the realistic bodies: hip to knee, knee to ankle, ankle above the ground, toe ball and heel from the ankle. */
const A = 0.42, B = 0.41, ANKLE = 0.1, BALL = 0.13, HEEL = 0.05, HIP = A + B + ANKLE, HALF = 0.09;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const running = (speed: number) => smooth(2.2, 3.4, speed);

/** Length of one step (m) at a speed (m/s): the walk phase advances by π per step. */
export function stepLength(speed: number): number {
  return Math.min(2.1, 0.34 + 0.22 * speed + running(speed) * 0.12);
}

/** Ankle place (z forward, y up, from the point under the hip) and foot pitch (toe down positive) at `u` of the cycle. */
function foot(u: number, cycle: number, duty: number, run: number, out: { z: number; y: number; a: number }) {
  const off = lerp(-0.045, -0.11, run), front = cycle * duty * 0.5 + off;
  const strike = lerp(-0.32, -0.06, run), push = lerp(0.72, 0.85, run);
  const planted = (v: number) => {
    const a = v < 0.14 * duty ? strike * (1 - smooth(0, 0.14 * duty, v)) : push * smooth(0.52 * duty, duty * 1.04, v) ** 1.25;
    const pivot = a > 0 ? BALL : -HEEL; // the foot turns about the ball or the heel
    out.z = front - cycle * v + pivot + ANKLE * Math.sin(a) - pivot * Math.cos(a);
    out.y = ANKLE * Math.cos(a) + pivot * Math.sin(a);
    out.a = a;
  };
  if (u < duty) return planted(u);
  const s = (u - duty) / (1 - duty);
  planted(0);
  const z1 = out.z, y1 = out.y, a1 = out.a;
  planted(duty);
  const z0 = out.z, y0 = out.y, a0 = out.a, m = -cycle * (1 - duty) * 0.55, s2 = s * s, s3 = s2 * s;
  out.z = (2 * s3 - 3 * s2 + 1) * z0 + (s3 - 2 * s2 + s) * m + (3 * s2 - 2 * s3) * z1 + (s3 - s2) * m;
  out.y = lerp(y0, y1, smooth(0, 1, s)) + lerp(0.035, 0.27, run) * Math.sin(Math.PI * s ** 0.8) ** 1.5;
  out.a = s < 0.62 ? lerp(a0, lerp(-0.1, 0.35, run), smooth(0, 0.62, s)) : lerp(lerp(-0.1, 0.35, run), a1, smooth(0.62, 1, s));
}

const f = { z: 0, y: 0, a: 0 }, legs = [{ z: 0, y: 0, a: 0 }, { z: 0, y: 0, a: 0 }];

/**
 * Fills the pose for a step cycle. `phase` 0 = the left heel touches the ground, 2π = one left and
 * one right step. `v` (0..1) is the person's own manner: arm swing, posture, sway.
 */
export function gait(out: Pose, phase: number, speed: number, v = 0.5): void {
  const run = running(speed), cycle = 2 * stepLength(speed), TAU = Math.PI * 2;
  const duty = Math.min(lerp(0.61, 0.36, run), lerp(0.86, 0.74, run) / cycle);
  const u = ((phase / TAU) % 1 + 1) % 1, k = clamp(speed / 1.4, 0.4, 1.15);
  const c = Math.cos(TAU * u), s = Math.sin(TAU * u);
  const twist = -lerp(0.075, 0.13, run) * k * c, lean = lerp(0.015 + v * 0.03, 0.1 + 0.012 * speed, run);
  // Lowest just after a foot lands, highest over the straight leg (walk) or in the air (run).
  const mid = Math.cos(2 * TAU * (u - duty * 0.5));
  let y = lerp(-0.022 - 0.014 * k * (1 - mid), -0.05 - 0.03 * mid, run);
  for (const i of [0, 1]) {
    const ul = (u + i * 0.5) % 1;
    foot(ul, cycle, duty, run, f);
    f.z += (i ? -1 : 1) * HALF * Math.sin(twist); // the turning pelvis carries the hip joint along
    Object.assign(legs[i], f);
    // The pelvis sinks as much as a planted leg needs to reach the ground.
    // Its hold fades in and out around the contact, so the body never jerks.
    const gone = ul < duty ? 0 : Math.min(ul - duty, 1 - ul) / (0.4 * (1 - duty));
    if (gone < 1) y = Math.min(y, Math.sqrt(Math.max(0.2, (A + B) ** 2 * 0.992 - f.z * f.z)) + f.y - HIP + gone * gone * 0.3);
  }
  out.y = y;
  out.twist = twist;
  out.lean = lean;
  // The pelvis drops a little on the swinging side while the weight moves over the standing leg.
  const side = Math.sin(TAU * u + 0.35);
  out.sway = side * lerp(0.03, 0.045, run) * k * (0.7 + 0.6 * v);
  out.x = side * lerp(0.022, 0.012, run);
  for (const i of [0, 1]) {
    const L = legs[i], dy = HIP + y - L.y, d = clamp(Math.hypot(L.z, dy), 0.25, (A + B) * 0.998);
    const thigh = Math.atan2(-L.z, dy) - Math.acos(clamp((A * A + d * d - B * B) / (2 * A * d), -1, 1));
    const knee = Math.PI - Math.acos(clamp((A * A + B * B - d * d) / (2 * A * B), -1, 1));
    const hip: [number, number] = [thigh - lean, (i ? 1 : -1) * lerp(0.018, 0.045, run) - out.sway - out.x / 0.9];
    if (i) { out.rHip = hip; out.rKnee = knee; out.rFoot = L.a - thigh - knee; }
    else { out.lHip = hip; out.lKnee = knee; out.lFoot = L.a - thigh - knee; }
  }
  // Arms hang loose and swing against the legs, the forearm a moment later than the upper arm.
  const amp = lerp(0.2 + 0.2 * v, 0.62, run) * k, lag = Math.cos(TAU * u - 0.55);
  const arm = (d: number): [number, number, number] => [-lerp(0.04, 0.12, run) + d * c * amp, 0, 0];
  out.lSh = arm(1);
  out.rSh = arm(-1);
  out.lSh[2] = lerp(0.075, 0.13, run);
  out.rSh[2] = -out.lSh[2];
  out.lSh[1] = -lerp(0.03, 0.4, run);
  out.rSh[1] = -out.lSh[1];
  out.lEl = -lerp(0.1 + (0.13 - 0.17 * lag) * k, 1.55 - 0.22 * lag, run);
  out.rEl = -lerp(0.1 + (0.13 + 0.17 * lag) * k, 1.55 + 0.22 * lag, run);
  // Shoulders turn against the hips; the head stays level and looks ahead.
  out.chestTwist = -twist * lerp(1.9, 2.1, run);
  out.chestX = lerp(0.012 * mid, 0.05, run);
  out.chestZ = -out.sway * 1.25;
  out.headX = -(lean + out.chestX) * 0.75 + 0.02 - 0.012 * mid;
  out.headY = -(twist + out.chestTwist) * 0.9 + 0.02 * s;
  out.headZ = -(out.sway + out.chestZ) * 0.9;
}

/** Mixes pose `b` into `a` (0 = a, 1 = b). */
export function blendPose(a: Pose, b: Pose, t: number): void {
  const pa = a as unknown as Record<string, number | number[]>, pb = b as unknown as Record<string, number | number[]>;
  for (const key of Object.keys(pa)) {
    const x = pa[key], y = pb[key];
    if (Array.isArray(x)) x.forEach((q, i) => (x[i] = lerp(q, (y as number[])[i], t)));
    else pa[key] = lerp(x, y as number, t);
  }
}
