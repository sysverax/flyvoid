import { MAX_PLAUSIBLE_ALLOTMENT } from "../../common/constants/hotel-selection.constants";
import { AvailabilityHotel } from "../hotel-providers/hotel-provider.interface";

export interface DroppedHotel {
  hotelCode: string;
  hotelName: string;
  reason: "no_star_rating" | "no_valid_rates" | "no_coordinates";
}

export interface SanitizeResult {
  hotels: AvailabilityHotel[];
  dropped: DroppedHotel[];
  /** Rates whose allotment was above the plausible maximum and was capped. */
  cappedAllotments: Array<{ hotelCode: string; rateKey: string; from: number }>;
}

/**
 * Cleans a supplier search result before selection:
 *  - hotels with no star rating (stars below 1) are dropped;
 *  - rates with no usable price are dropped, and hotels left without rates too;
 *  - an implausible allotment (supplier errors such as 131,103 rooms) is capped.
 * The input is not changed.
 */
export function sanitizeHotels(
  hotels: AvailabilityHotel[],
  maxAllotment: number = MAX_PLAUSIBLE_ALLOTMENT,
): SanitizeResult {
  const result: SanitizeResult = { hotels: [], dropped: [], cappedAllotments: [] };
  for (const hotel of hotels) {
    if (!Number.isFinite(hotel.stars) || hotel.stars < 1) {
      result.dropped.push({
        hotelCode: hotel.hotelCode,
        hotelName: hotel.hotelName,
        reason: "no_star_rating",
      });
      continue;
    }
    const rates = hotel.rates
      .filter((rate) => Number.isFinite(rate.netPrice) && rate.netPrice > 0)
      .map((rate) => {
        if (rate.allotment !== null && rate.allotment > maxAllotment) {
          result.cappedAllotments.push({
            hotelCode: hotel.hotelCode,
            rateKey: rate.rateKey,
            from: rate.allotment,
          });
          return { ...rate, allotment: maxAllotment };
        }
        return rate;
      });
    if (rates.length === 0) {
      result.dropped.push({
        hotelCode: hotel.hotelCode,
        hotelName: hotel.hotelName,
        reason: "no_valid_rates",
      });
      continue;
    }
    result.hotels.push({ ...hotel, rates });
  }
  return result;
}
