const clamp01 = (value: number): number =>
  Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

/**
 * (max - value) / (max - min), never below 0. When every hotel has the same
 * value (max = min) nobody is worse than anybody else, so the score is 1.
 */
function lowerIsBetter(value: number, min: number, max: number): number {
  if (max <= min) return 1;
  return clamp01((max - value) / (max - min));
}

export const costScore = lowerIsBetter;
export const distanceScore = lowerIsBetter;

/** (stars - cabin minimum) / (highest stars - cabin minimum); 0 when all hotels have the same stars. */
export function starScore(
  stars: number,
  cabinMinStars: number,
  highestStars: number,
): number {
  if (highestStars <= cabinMinStars) return 0;
  return clamp01((stars - cabinMinStars) / (highestStars - cabinMinStars));
}

/** min(rooms left, PNRs left) / PNRs left. */
export function capacityScore(roomsLeft: number, pnrsLeft: number): number {
  if (pnrsLeft <= 0) return 1;
  return clamp01(Math.min(Math.max(roomsLeft, 0), pnrsLeft) / pnrsLeft);
}

/**
 * (highest fee - this fee) / highest fee, fees in the same currency: no fee
 * scores 1, the highest fee on the flight scores 0. When nobody has a fee,
 * everybody scores 1.
 */
export function noFeeScore(fee: number, highestFee: number): number {
  if (fee <= 0 || highestFee <= 0) return 1;
  return clamp01((highestFee - fee) / highestFee);
}

/** The fallback when fees are in different currencies: no fee 1, any fee 0. */
export function noFeeYesNo(fee: number): number {
  return fee > 0 ? 0 : 1;
}
