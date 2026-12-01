import { distanceKm } from "../../common/utils/geo.util";
import { CandidateRoomPlan } from "../entities/hotel-allocation-option.entity";
import {
  AvailabilityHotel,
  RoomOccupancy,
} from "../hotel-providers/hotel-provider.interface";
import {
  agedShapeKey,
  PlannedCandidate,
  shapeKey,
} from "../hotel-allocation.planner";
import { EngineBundle, EngineCandidate, EngineHotel } from "./engine";
import { summarizePayAtProperty } from "./fees";
import { DroppedHotel } from "./sanitize";

export interface EngineHotels {
  hotels: EngineHotel[];
  /** Hotels left out, with the reason. */
  dropped: DroppedHotel[];
  /** Rates left out because they are not priced in the platform currency. */
  skippedRates: number;
}

/**
 * Turns a cleaned supplier search into what the selection engine needs: each
 * hotel's distance from the airport and rates with room price (platform
 * currency), allotment and pay-at-property fees (kept in the supplier's
 * currency). A hotel with no coordinates cannot be placed on a radius and is
 * left out. Rates in another currency are left out too: the engine's room
 * prices are USD and are never converted.
 */
export function toEngineHotels(
  hotels: AvailabilityHotel[],
  airport: { latitude: number; longitude: number },
  currency: string,
): EngineHotels {
  const result: EngineHotels = { hotels: [], dropped: [], skippedRates: 0 };
  for (const hotel of hotels) {
    const latitude = Number(hotel.latitude);
    const longitude = Number(hotel.longitude);
    if (
      hotel.latitude == null ||
      hotel.longitude == null ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      result.dropped.push({
        hotelCode: hotel.hotelCode,
        hotelName: hotel.hotelName,
        reason: "no_coordinates",
      });
      continue;
    }
    const rates = hotel.rates.flatMap((rate) => {
      if (rate.currency?.toUpperCase() !== currency.toUpperCase()) {
        result.skippedRates += 1;
        return [];
      }
      if (!((rate.allotment ?? 0) > 0)) return [];
      return [
        {
          rateKey: rate.rateKey,
          price: rate.netPrice,
          allotment: rate.allotment ?? 0,
          adults: rate.adults,
          children: rate.children,
          childrenAges: rate.childrenAges,
          rooms: rate.rooms,
          fees: summarizePayAtProperty(rate.taxesAtProperty),
        },
      ];
    });
    if (rates.length === 0) {
      result.dropped.push({
        hotelCode: hotel.hotelCode,
        hotelName: hotel.hotelName,
        reason: "no_valid_rates",
      });
      continue;
    }
    result.hotels.push({
      hotelCode: hotel.hotelCode,
      hotelName: hotel.hotelName,
      stars: hotel.stars,
      distanceKm: distanceKm(airport, { latitude, longitude }),
      rates,
    });
  }
  return result;
}

/** One warning line for hotels and rates the recommendation could not consider. */
export function leftOutWarnings(
  dropped: DroppedHotel[],
  skippedRates: number,
  currency: string,
): string[] {
  const warnings: string[] = [];
  const labels: Record<DroppedHotel["reason"], string> = {
    no_star_rating: "no star rating",
    no_coordinates: "no coordinates",
    no_valid_rates: "no usable rates",
  };
  for (const reason of Object.keys(labels) as DroppedHotel["reason"][]) {
    const count = dropped.filter((hotel) => hotel.reason === reason).length;
    if (count > 0) {
      warnings.push(`${count} hotel(s) were not considered: ${labels[reason]}`);
    }
  }
  if (skippedRates > 0) {
    warnings.push(
      `${skippedRates} rate(s) were not considered: not priced in ${currency}`,
    );
  }
  return warnings;
}

/** Adds the order search's hotels to the single-room search's, one entry per hotel. */
export function mergeHotels(
  hotels: AvailabilityHotel[],
  orderHotels: AvailabilityHotel[],
): AvailabilityHotel[] {
  const merged = new Map(
    hotels.map((hotel) => [hotel.hotelCode, { ...hotel, rates: [...hotel.rates] }]),
  );
  for (const hotel of orderHotels) {
    const existing = merged.get(hotel.hotelCode);
    if (!existing) {
      merged.set(hotel.hotelCode, { ...hotel, rates: [...hotel.rates] });
      continue;
    }
    const known = new Set(existing.rates.map((rate) => rate.rateKey));
    existing.rates.push(...hotel.rates.filter((rate) => !known.has(rate.rateKey)));
  }
  return [...merged.values()];
}

/** The distinct multi-room splits, which are also searched as whole orders (one hotel per PNR). */
export function multiRoomCombinations(
  splits: RoomOccupancy[][],
): RoomOccupancy[][] {
  const combinations = new Map<string, RoomOccupancy[]>();
  for (const split of splits) {
    if (split.length < 2) continue;
    combinations.set(split.map(agedShapeKey).sort().join("+"), split);
  }
  return [...combinations.values()];
}

/** The rooms a placement needs, grouped by guests, for the saved plan. */
export function roomPlanOf(bundle: EngineBundle): Array<{
  adults: number;
  children: number;
  roomsNeeded: number;
}> {
  const plan = new Map<
    string,
    { adults: number; children: number; roomsNeeded: number }
  >();
  for (const { shape } of bundle.rooms) {
    const key = shapeKey(shape);
    const entry = plan.get(key) ?? {
      adults: shape.adults,
      children: shape.children,
      roomsNeeded: 0,
    };
    entry.roomsNeeded += 1;
    plan.set(key, entry);
  }
  return [...plan.values()];
}

/**
 * The engine's hotels for one PNR as the candidates the booking loop tries in
 * order: the chosen hotel first, then its fallbacks. Each room carries the
 * rate the engine picked for it, so booking uses exactly those rates; a
 * multiroom order rate books all the PNR's rooms as one order in one hotel.
 */
export function toPlannedCandidates(
  candidates: EngineCandidate[],
  hotels: Map<string, AvailabilityHotel>,
  currency: string,
): PlannedCandidate[] {
  const planned: PlannedCandidate[] = [];
  for (const candidate of candidates) {
    const hotel = hotels.get(candidate.hotelCode);
    if (!hotel) continue;
    const rateByKey = new Map(hotel.rates.map((rate) => [rate.rateKey, rate]));
    const rooms: CandidateRoomPlan[] = [];
    const first = rateByKey.get(candidate.bundle.rooms[0]?.rateKey ?? "");
    const isOrder = !!first?.rooms;

    if (isOrder && first) {
      const option = {
        rateKey: first.rateKey,
        adults: first.adults,
        children: first.children,
        netPrice: first.netPrice,
        allotment: first.allotment ?? 0,
        inPool: true,
        orderRooms: candidate.bundle.roomCount,
      };
      for (const { adults, children, roomsNeeded } of roomPlanOf(candidate.bundle)) {
        rooms.push({ adults, children, roomsNeeded, rateOptions: [option] });
      }
    } else {
      const grouped = new Map<string, CandidateRoomPlan>();
      for (const { rateKey, shape } of candidate.bundle.rooms) {
        const rate = rateByKey.get(rateKey);
        if (!rate) continue;
        const key = `${rateKey}|${shapeKey(shape)}`;
        const entry = grouped.get(key) ?? {
          adults: shape.adults,
          children: shape.children,
          roomsNeeded: 0,
          rateOptions: [
            {
              rateKey,
              adults: rate.adults,
              children: rate.children,
              netPrice: rate.netPrice,
              allotment: rate.allotment ?? 0,
              inPool: true,
            },
          ],
        };
        entry.roomsNeeded += 1;
        grouped.set(key, entry);
      }
      rooms.push(...grouped.values());
    }

    planned.push({
      hotelCode: hotel.hotelCode,
      hotelName: hotel.hotelName,
      category: hotel.category,
      stars: hotel.stars,
      tier: "pool",
      estimatedPrice: candidate.bundle.price,
      currency,
      rooms,
    });
  }
  return planned;
}
