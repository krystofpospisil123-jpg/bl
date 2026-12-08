// Shared shader uniforms for the time of day and the weather (read by facades, ground, cars).
/** 0 = full day .. 1 = dark night (lit windows, lamps, headlights). */
export const nightU = { value: 0 };
/** 0 = dry .. 1 = soaking wet (dark glossy asphalt). */
export const wetU = { value: 0 };
