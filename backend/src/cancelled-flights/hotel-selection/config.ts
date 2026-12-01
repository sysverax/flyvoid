import {
  DEFAULT_MIN_STARS,
  DEFAULT_PAY_AT_PROPERTY_MODE,
  DEFAULT_RADIUS_PREFERENCES_KM,
  FactorWeights,
  MIN_STARS_LIMITS,
  PAY_AT_PROPERTY_FEE_ADJUSTMENT,
  PayAtPropertyMode,
  RADIUS_PREFERENCE_LIMITS,
  SITUATION_ADJUSTMENTS,
  SituationKey,
  STANDARD_WEIGHTS,
} from "../../common/constants/hotel-selection.constants";
import { TravelClass } from "../entities/enums";

/**
 * What an airline may override (set by the admin when the airline is invited);
 * every field is optional and null means "use the platform default".
 */
export interface HotelSelectionOverrides {
  radiusPreferencesKm?: number[] | null;
  minStars?: Partial<Record<TravelClass, number | null>> | null;
  payAtPropertyMode?: PayAtPropertyMode | null;
}

/**
 * The settings a run works with: the airline's three settings merged over the
 * defaults, plus the platform-wide weights and adjustments.
 */
export interface HotelSelectionConfig {
  radiusPreferencesKm: number[];
  minStars: Record<TravelClass, number>;
  payAtPropertyMode: PayAtPropertyMode;
  standardWeights: Record<TravelClass, FactorWeights>;
  /** Added to a cabin's weights in Airline pays and Passenger pays mode. */
  feeAdjustment: FactorWeights;
  situationAdjustments: Record<SituationKey, FactorWeights>;
}

export class HotelSelectionConfigError extends Error {
  constructor(readonly errors: string[]) {
    super(errors.join("; "));
    this.name = "HotelSelectionConfigError";
  }
}

const CABINS = Object.values(TravelClass);

function validateRadiusPreferences(values: number[]): string[] {
  const errors: string[] = [];
  if (values.length < 1 || values.length > RADIUS_PREFERENCE_LIMITS.maxCount) {
    errors.push(
      `radiusPreferencesKm needs 1 to ${RADIUS_PREFERENCE_LIMITS.maxCount} values`,
    );
  }
  for (const value of values) {
    if (!Number.isInteger(value) || value <= 0) {
      errors.push("radiusPreferencesKm values must be whole kilometres above 0");
      break;
    }
    if (value > RADIUS_PREFERENCE_LIMITS.maxKm) {
      errors.push(
        `radiusPreferencesKm values cannot be more than ${RADIUS_PREFERENCE_LIMITS.maxKm} km`,
      );
      break;
    }
  }
  for (let index = 1; index < values.length; index++) {
    if (!(values[index] > values[index - 1])) {
      errors.push("radiusPreferencesKm values must be strictly ascending");
      break;
    }
  }
  return errors;
}

/**
 * Merges an airline's overrides over the defaults and validates the result.
 * Throws HotelSelectionConfigError listing every problem found.
 */
export function resolveHotelSelectionConfig(
  overrides?: HotelSelectionOverrides | null,
): HotelSelectionConfig {
  const errors: string[] = [];

  const radiusPreferencesKm = [
    ...(overrides?.radiusPreferencesKm ?? DEFAULT_RADIUS_PREFERENCES_KM),
  ];
  errors.push(...validateRadiusPreferences(radiusPreferencesKm));

  const minStars = { ...DEFAULT_MIN_STARS } as Record<TravelClass, number>;
  for (const cabin of CABINS) {
    const value = overrides?.minStars?.[cabin];
    if (value === undefined || value === null) continue;
    if (
      !Number.isInteger(value) ||
      value < MIN_STARS_LIMITS.min ||
      value > MIN_STARS_LIMITS.max
    ) {
      errors.push(
        `minStars.${cabin} must be a whole number from ${MIN_STARS_LIMITS.min} to ${MIN_STARS_LIMITS.max}`,
      );
    } else {
      minStars[cabin] = value;
    }
  }

  const payAtPropertyMode =
    overrides?.payAtPropertyMode ?? DEFAULT_PAY_AT_PROPERTY_MODE;
  if (!Object.values(PayAtPropertyMode).includes(payAtPropertyMode)) {
    errors.push(
      `payAtPropertyMode must be one of ${Object.values(PayAtPropertyMode).join(", ")}`,
    );
  }

  if (errors.length > 0) {
    throw new HotelSelectionConfigError(errors);
  }

  return {
    radiusPreferencesKm,
    minStars,
    payAtPropertyMode,
    standardWeights: { ...STANDARD_WEIGHTS },
    feeAdjustment: { ...PAY_AT_PROPERTY_FEE_ADJUSTMENT },
    situationAdjustments: { ...SITUATION_ADJUSTMENTS },
  };
}
