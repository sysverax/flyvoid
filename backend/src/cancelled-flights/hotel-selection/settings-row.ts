import { AirlineHotelSelectionSettingsEntity } from "../../airline/entities/airline-hotel-selection-settings.entity";
import { TravelClass } from "../entities/enums";
import { HotelSelectionOverrides } from "./config";

/** An airline's saved settings row as overrides; empty columns stay null (platform default). */
export function overridesFromRow(
  row: AirlineHotelSelectionSettingsEntity,
): HotelSelectionOverrides {
  const minStars = {
    [TravelClass.FIRST_CLASS]: row.minStarsFirstClass,
    [TravelClass.BUSINESS]: row.minStarsBusiness,
    [TravelClass.PREMIUM_ECONOMY]: row.minStarsPremiumEconomy,
    [TravelClass.ECONOMY]: row.minStarsEconomy,
  };
  const hasMinStars = Object.values(minStars).some((value) => value !== null);
  return {
    radiusPreferencesKm: row.radiusPreferencesKm,
    minStars: hasMinStars ? minStars : null,
    payAtPropertyMode: row.payAtPropertyMode,
  };
}
