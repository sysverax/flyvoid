import {
  CABIN_ALLOCATION_ORDER,
  CAPACITY_PRICE_BAND,
  FactorWeights,
  PayAtPropertyMode,
} from "../../common/constants/hotel-selection.constants";
import { TravelClass } from "../entities/enums";
import { RoomOccupancy } from "../hotel-providers/hotel-provider.interface";
import { agedShapeKey, combinationKey } from "../hotel-allocation.planner";
import { HotelSelectionConfig } from "./config";
import { FeeAmount, mergeFees } from "./fees";
import {
  capacityScore,
  costScore,
  distanceScore,
  noFeeScore,
  noFeeYesNo,
  starScore,
} from "./scoring";
import { computeWeights, SituationFlags } from "./weights";

const EPSILON = 1e-9;

/** One purchasable rate of a hotel: room prices in USD, pay-at-property fees in the supplier's currency. */
export interface EngineRate {
  rateKey: string;
  /** Room price for the stay; for an order rate, the total of all its rooms. */
  price: number;
  /** Rooms left on the rate (an order rate books all its rooms from this count). */
  allotment: number;
  adults: number;
  children: number;
  /** Ages the supplier priced the rate for, when known. */
  childrenAges?: number[];
  /** Multiroom order rate: the rooms booked together. */
  rooms?: RoomOccupancy[];
  /** Pay-at-property fees of the whole rate for the whole stay, per currency; empty for none. Never converted. */
  fees: FeeAmount[];
}

export interface EngineHotel {
  hotelCode: string;
  hotelName: string;
  stars: number;
  distanceKm: number;
  rates: EngineRate[];
  /**
   * Total rooms the supplier reports left, when only some of them have rates
   * (the reference flights of the algorithm document). Capacity then counts
   * these minus the rooms booked here, instead of counting rates. Leave unset
   * when every rate is loaded.
   */
  roomsLeft?: number;
}

export interface EnginePnr {
  id: number;
  pnr: string;
  cabin: TravelClass;
  /** Room splits that house the party: the preferred one first, then fallbacks. */
  splits: RoomOccupancy[][];
  /** Placement order inside the cabin. */
  order: number;
}

export interface EngineInput {
  config: HotelSelectionConfig;
  hotels: EngineHotel[];
  pnrs: EnginePnr[];
  nights: number;
  /**
   * PNRs that need the same kind of hotel (same cabin and room split) get
   * fallback hotels until the candidates together hold this multiple of the
   * rooms those PNRs need (1.5: 50% more).
   */
  fallbackSupplyRatio: number;
  /** Situations that hold for the flight. */
  situations: SituationFlags;
}

export interface FactorScores {
  cost: number;
  distance: number;
  stars: number;
  capacity: number;
  /** 1 for no fee down to 0 for the highest fee; null when the factor's weight is 0 (not scored). */
  noFee: number | null;
}

export interface EngineBundle {
  rateKeys: Array<{ rateKey: string; rooms: number }>;
  /** Room cost of the bundle in USD; fees are never added to it. */
  price: number;
  /** Pay-at-property fees of the bundle, per currency. */
  fees: FeeAmount[];
  roomCount: number;
  /** The rate booked for each room of the party, with the room's guests. */
  rooms: Array<{ rateKey: string; shape: RoomOccupancy }>;
}

export interface EngineCandidate {
  hotelCode: string;
  score: number;
  bundle: EngineBundle;
}

export interface EngineAssignment {
  pnrId: number;
  pnr: string;
  cabin: TravelClass;
  ring: number;
  radiusKm: number;
  hotelCode: string;
  hotelName: string;
  stars: number;
  distanceKm: number;
  bundle: EngineBundle;
  score: number;
  factors: FactorScores;
  weights: FactorWeights;
  runnerUp: { hotelCode: string; score: number } | null;
  ranges: {
    price: { min: number; max: number };
    distance: { min: number; max: number };
    highestStars: number;
    cabinMinStars: number;
  };
  /**
   * The chosen hotel first, then the next best hotels of the same ring, enough
   * to hold fallbackSupplyRatio times the rooms the PNR's group needs.
   */
  candidates: EngineCandidate[];
}

export interface EngineUnallocated {
  pnrId: number;
  pnr: string;
  cabin: TravelClass;
  reason: string;
}

export interface EngineRanking {
  cabin: TravelClass;
  ring: number;
  radiusKm: number;
  hotels: Array<{
    hotelCode: string;
    hotelName: string;
    score: number;
    factors: FactorScores;
  }>;
}

export interface EngineSummary {
  roomCostUsd: number;
  /** Airline pays mode: the fees the airline owes, per currency, never added to roomCostUsd. */
  feesPaidByAirline: FeeAmount[];
  /** Passenger pays mode: the fees the passengers pay at the hotels, per currency. */
  feesPaidByPassengers: FeeAmount[];
  averageDistanceKm: number;
  averageStars: number;
  pnrsPerRing: Record<number, number>;
  unallocated: number;
}

export interface EngineResult {
  assignments: EngineAssignment[];
  unallocated: EngineUnallocated[];
  rankings: EngineRanking[];
  warnings: string[];
  summary: EngineSummary;
}

interface Scored {
  hotel: EngineHotel;
  bundle: EngineBundle;
  factors: FactorScores;
  total: number;
}

/** Lower hotel code wins a tie; numeric codes compare as numbers. */
function compareHotelCode(a: string, b: string): number {
  const numeric = /^\d+$/;
  if (numeric.test(a) && numeric.test(b)) return Number(a) - Number(b);
  return a.localeCompare(b);
}

/** PNRs with the same splits need the same kind of hotel. */
const splitsKey = (splits: RoomOccupancy[][]): string =>
  splits.map((split) => split.map(agedShapeKey).sort().join("+")).join("|");

/** Every child's age of the room is among the ages the rate was priced for (unknown ages match). */
const agesMatch = (rate: EngineRate, room: RoomOccupancy): boolean => {
  const wanted = room.childrenAges ?? [];
  const priced = rate.childrenAges ?? [];
  if (room.children === 0 || wanted.length === 0 || priced.length === 0) {
    return true;
  }
  const left = [...priced];
  for (const age of wanted) {
    const index = left.indexOf(age);
    if (index === -1) return false;
    left.splice(index, 1);
  }
  return true;
};

const fits = (rate: EngineRate, room: RoomOccupancy): boolean =>
  rate.adults >= room.adults &&
  rate.children >= room.children &&
  agesMatch(rate, room);

const oversize = (rate: EngineRate, room: RoomOccupancy): number =>
  rate.adults + rate.children - (room.adults + room.children);

const bundleFeeTotal = (bundle: EngineBundle): number =>
  bundle.fees.reduce((sum, fee) => sum + fee.amount, 0);

const bundleFeeCurrencies = (bundle: EngineBundle): string[] =>
  bundle.fees.filter((fee) => fee.amount > 0).map((fee) => fee.currency);

export function runHotelSelection(input: EngineInput): EngineResult {
  const { config, hotels, nights } = input;
  const mode = config.payAtPropertyMode;
  const warnings: string[] = [];
  const remaining = new Map<string, number>();
  const initialStock = new Map<string, number>();
  const bookedByHotel = new Map<string, number>();
  for (const hotel of hotels) {
    for (const rate of hotel.rates) {
      remaining.set(rate.rateKey, rate.allotment);
      initialStock.set(rate.rateKey, rate.allotment);
    }
  }

  /** A rate that may be sold in this mode: Exclude removes every rate with a fee. */
  const rateAllowed = (rate: EngineRate): boolean =>
    !(
      mode === PayAtPropertyMode.EXCLUDE &&
      rate.fees.some((fee) => fee.amount > 0)
    );

  const bundleForSplit = (
    hotel: EngineHotel,
    split: RoomOccupancy[],
    stock: Map<string, number>,
    allowed: (rate: EngineRate) => boolean,
  ): EngineBundle | null => {
    let best: EngineBundle | null = null;
    const take = (candidate: EngineBundle) => {
      if (
        !best ||
        candidate.price <
          best.price - EPSILON
      ) {
        best = candidate;
      }
    };

    if (split.length > 1) {
      const key = combinationKey(split);
      const orders = hotel.rates
        .filter(
          (rate) =>
            rate.rooms &&
            allowed(rate) &&
            combinationKey(rate.rooms) === key &&
            (stock.get(rate.rateKey) ?? 0) >= split.length,
        )
        .sort(
          (a, b) =>
            a.price - b.price ||
            a.rateKey.localeCompare(b.rateKey),
        );
      if (orders[0]) {
        take({
          rateKeys: [{ rateKey: orders[0].rateKey, rooms: split.length }],
          price: orders[0].price,
          fees: orders[0].fees,
          roomCount: split.length,
          rooms: split.map((shape) => ({ rateKey: orders[0].rateKey, shape })),
        });
      }
    }

    const used = new Map<string, number>();
    const bundle: EngineBundle = {
      rateKeys: [],
      price: 0,
      fees: [],
      roomCount: 0,
      rooms: [],
    };
    let complete = true;
    const biggestFirst = [...split].sort(
      (a, b) => b.adults + b.children - (a.adults + a.children),
    );
    for (const room of biggestFirst) {
      const pick = hotel.rates
        .filter(
          (rate) =>
            !rate.rooms &&
            allowed(rate) &&
            fits(rate, room) &&
            (stock.get(rate.rateKey) ?? 0) - (used.get(rate.rateKey) ?? 0) >= 1,
        )
        .sort(
          (a, b) =>
            a.price - b.price ||
            oversize(a, room) - oversize(b, room) ||
            a.rateKey.localeCompare(b.rateKey),
        )[0];
      if (!pick) {
        complete = false;
        break;
      }
      used.set(pick.rateKey, (used.get(pick.rateKey) ?? 0) + 1);
      bundle.price += pick.price;
      bundle.fees = mergeFees(bundle.fees, pick.fees);
      bundle.roomCount += 1;
      bundle.rooms.push({ rateKey: pick.rateKey, shape: room });
    }
    if (complete && bundle.roomCount > 0) {
      bundle.rateKeys = [...used].map(([rateKey, rooms]) => ({ rateKey, rooms }));
      take(bundle);
    }
    return best;
  };

  /** The cheapest bundle of the hotel for the splits; ties keep the earlier split. */
  const bestBundle = (
    hotel: EngineHotel,
    splits: RoomOccupancy[][],
    stock: Map<string, number>,
    allowed: (rate: EngineRate) => boolean = rateAllowed,
  ): EngineBundle | null => {
    let best: EngineBundle | null = null;
    for (const split of splits) {
      const candidate = bundleForSplit(hotel, split, stock, allowed);
      if (!candidate) continue;
      if (
        !best ||
        candidate.price <
          best.price - EPSILON ||
        (Math.abs(
          candidate.price -
            best.price,
        ) <= EPSILON &&
          candidate.roomCount < best.roomCount)
      ) {
        best = candidate;
      }
    }
    return best;
  };

  /**
   * Price ceiling of the capacity count: the band times the hotel's cheapest
   * bundle for this party when nothing is booked yet.
   */
  const bandCache = new Map<string, number>();
  const bandCeiling = (hotel: EngineHotel, splits: RoomOccupancy[][]): number => {
    const key = `${hotel.hotelCode}|${JSON.stringify(splits)}`;
    let ceiling = bandCache.get(key);
    if (ceiling === undefined) {
      const cheapest = bestBundle(hotel, splits, initialStock);
      ceiling = cheapest
        ? cheapest.price * CAPACITY_PRICE_BAND
        : 0;
      bandCache.set(key, ceiling);
    }
    return ceiling;
  };

  /** How many bundles (up to pnrsLeft) the hotel still has within its price band. */
  const capacityUnits = (
    hotel: EngineHotel,
    splits: RoomOccupancy[][],
    pnrsLeft: number,
  ): number => {
    if (hotel.roomsLeft !== undefined) {
      return Math.min(
        pnrsLeft,
        Math.max(0, hotel.roomsLeft - (bookedByHotel.get(hotel.hotelCode) ?? 0)),
      );
    }
    const ceiling = bandCeiling(hotel, splits);
    if (splits.every((split) => split.length === 1)) {
      let units = 0;
      for (const rate of hotel.rates) {
        if (
          !rate.rooms &&
          rateAllowed(rate) &&
          rate.price <= ceiling + EPSILON &&
          splits.some((split) => fits(rate, split[0]))
        ) {
          units += Math.max(remaining.get(rate.rateKey) ?? 0, 0);
          if (units >= pnrsLeft) return pnrsLeft;
        }
      }
      return units;
    }
    const stock = new Map(
      hotel.rates.map((rate) => [rate.rateKey, remaining.get(rate.rateKey) ?? 0]),
    );
    let units = 0;
    while (units < pnrsLeft) {
      const bundle = bestBundle(hotel, splits, stock);
      if (!bundle || bundle.price > ceiling + EPSILON) break;
      for (const { rateKey, rooms } of bundle.rateKeys) {
        stock.set(rateKey, (stock.get(rateKey) ?? 0) - rooms);
      }
      units += 1;
    }
    return units;
  };

  const weightCache = new Map<string, FactorWeights>();
  const weightsFor = (pnr: EnginePnr): FactorWeights => {
    let weights = weightCache.get(pnr.cabin);
    if (!weights) {
      weights = computeWeights(pnr.cabin, mode, input.situations, config);
      weightCache.set(pnr.cabin, weights);
    }
    return weights;
  };

  const assignments: EngineAssignment[] = [];
  const unallocated: EngineUnallocated[] = [];
  const rankings: EngineRanking[] = [];
  const radii = config.radiusPreferencesKm;

  for (const cabin of CABIN_ALLOCATION_ORDER) {
    let pending = input.pnrs
      .filter((pnr) => pnr.cabin === cabin)
      .sort((a, b) => a.order - b.order || a.id - b.id);
    const cabinMinStars = config.minStars[cabin];

    for (let ringIndex = 0; ringIndex < radii.length && pending.length > 0; ringIndex++) {
      const radiusKm = radii[ringIndex];
      const ring = ringIndex + 1;

      // Step 1 for the hotel: stars and distance. Rooms are checked per PNR below.
      const inRing = hotels.filter(
        (hotel) => hotel.stars >= cabinMinStars && hotel.distanceKm <= radiusKm,
      );

      // Scaling ranges: hotels that can house at least one pending PNR, at their
      // cheapest room right now; fixed while this cabin fills this ring.
      const rangeHotels: EngineHotel[] = [];
      const unitPrices: number[] = [];
      const hotelFees: Array<{ perRoomNight: number; currencies: string[] }> = [];
      for (const hotel of inRing) {
        let cheapest: { unit: number; bundle: EngineBundle } | null = null;
        for (const pnr of pending) {
          const bundle = bestBundle(hotel, pnr.splits, remaining);
          if (!bundle) continue;
          const unit = bundle.price / bundle.roomCount;
          if (cheapest === null || unit < cheapest.unit) cheapest = { unit, bundle };
        }
        if (cheapest === null) continue;
        rangeHotels.push(hotel);
        unitPrices.push(cheapest.unit);
        hotelFees.push({
          perRoomNight:
            bundleFeeTotal(cheapest.bundle) /
            (cheapest.bundle.roomCount * Math.max(nights, 1)),
          currencies: bundleFeeCurrencies(cheapest.bundle),
        });
      }
      if (rangeHotels.length === 0) continue;

      // No-fee scale: the highest fee per room per night among these hotels.
      // Fees in more than one currency cannot be compared: yes/no instead.
      const flightCurrencies = new Set(hotelFees.flatMap((fee) => fee.currencies));
      const highestFee = Math.max(0, ...hotelFees.map((fee) => fee.perRoomNight));
      if (mode !== PayAtPropertyMode.EXCLUDE && flightCurrencies.size > 1) {
        const warning = `Pay-at-property fees are in more than one currency (${[...flightCurrencies].join(", ")}); the no-fee score is yes/no`;
        if (!warnings.includes(warning)) warnings.push(warning);
      }

      const ranges = {
        price: { min: Math.min(...unitPrices), max: Math.max(...unitPrices) },
        distance: {
          min: Math.min(...rangeHotels.map((hotel) => hotel.distanceKm)),
          max: Math.max(...rangeHotels.map((hotel) => hotel.distanceKm)),
        },
        highestStars: Math.max(...rangeHotels.map((hotel) => hotel.stars)),
        cabinMinStars,
      };

      const scoreHotels = (pnr: EnginePnr, pnrsLeft: number): Scored[] => {
        const weights = weightsFor(pnr);
        const scored: Scored[] = [];
        for (const hotel of rangeHotels) {
          const bundle = bestBundle(hotel, pnr.splits, remaining);
          if (!bundle) continue;
          const unit = bundle.price / bundle.roomCount;
          const feePerRoomNight =
            bundleFeeTotal(bundle) / (bundle.roomCount * Math.max(nights, 1));
          const feeCurrencies = bundleFeeCurrencies(bundle);
          const comparable =
            flightCurrencies.size <= 1 &&
            feeCurrencies.every((currency) => flightCurrencies.has(currency));
          const factors: FactorScores = {
            cost: costScore(unit, ranges.price.min, ranges.price.max),
            distance: distanceScore(
              hotel.distanceKm,
              ranges.distance.min,
              ranges.distance.max,
            ),
            stars: starScore(hotel.stars, cabinMinStars, ranges.highestStars),
            capacity: capacityScore(
              capacityUnits(hotel, pnr.splits, pnrsLeft),
              pnrsLeft,
            ),
            // Not scored when it carries no weight (Exclude mode: no fees at all).
            noFee:
              weights.noFee === 0
                ? null
                : comparable
                  ? noFeeScore(feePerRoomNight, highestFee)
                  : noFeeYesNo(feePerRoomNight),
          };
          const total =
            (factors.cost * weights.cost +
              factors.distance * weights.distance +
              factors.stars * weights.stars +
              factors.capacity * weights.capacity +
              (factors.noFee ?? 0) * weights.noFee) /
            100;
          scored.push({ hotel, bundle, factors, total });
        }
        return scored.sort(
          (a, b) =>
            (Math.abs(b.total - a.total) > EPSILON ? b.total - a.total : 0) ||
            a.hotel.distanceKm - b.hotel.distanceKm ||
            compareHotelCode(a.hotel.hotelCode, b.hotel.hotelCode),
        );
      };

      const firstRanking = scoreHotels(pending[0], pending.length);
      rankings.push({
        cabin,
        ring,
        radiusKm,
        hotels: firstRanking.map(({ hotel, factors, total }) => ({
          hotelCode: hotel.hotelCode,
          hotelName: hotel.hotelName,
          score: total,
          factors,
        })),
      });

      const stillPending: EnginePnr[] = [];
      for (let index = 0; index < pending.length; index++) {
        const pnr = pending[index];
        const scored = index === 0 ? firstRanking : scoreHotels(pnr, pending.length - index);
        const best = scored[0];
        if (!best) {
          stillPending.push(pnr);
          continue;
        }
        // Fallbacks, counted before the room is claimed: the PNRs still to
        // place that need the same kind of hotel, plus the buffer, set how many
        // rooms the candidate hotels must hold together.
        const groupKey = splitsKey(pnr.splits);
        const groupDemand = pending
          .slice(index)
          .filter((other) => splitsKey(other.splits) === groupKey).length;
        const supplyTarget = Math.ceil(groupDemand * input.fallbackSupplyRatio);
        const candidates: EngineCandidate[] = [];
        let candidateSupply = 0;
        for (const entry of scored) {
          candidates.push({
            hotelCode: entry.hotel.hotelCode,
            score: entry.total,
            bundle: entry.bundle,
          });
          candidateSupply += capacityUnits(entry.hotel, pnr.splits, supplyTarget);
          if (candidateSupply >= supplyTarget) break;
        }

        for (const { rateKey, rooms } of best.bundle.rateKeys) {
          remaining.set(rateKey, (remaining.get(rateKey) ?? 0) - rooms);
        }
        bookedByHotel.set(
          best.hotel.hotelCode,
          (bookedByHotel.get(best.hotel.hotelCode) ?? 0) + best.bundle.roomCount,
        );
        assignments.push({
          pnrId: pnr.id,
          pnr: pnr.pnr,
          cabin,
          ring,
          radiusKm,
          hotelCode: best.hotel.hotelCode,
          hotelName: best.hotel.hotelName,
          stars: best.hotel.stars,
          distanceKm: best.hotel.distanceKm,
          bundle: best.bundle,
          score: best.total,
          factors: best.factors,
          weights: weightsFor(pnr),
          runnerUp: scored[1]
            ? { hotelCode: scored[1].hotel.hotelCode, score: scored[1].total }
            : null,
          ranges,
          candidates,
        });
      }
      pending = stillPending;
    }

    const lastRadius = radii[radii.length - 1];
    for (const pnr of pending) {
      unallocated.push({
        pnrId: pnr.id,
        pnr: pnr.pnr,
        cabin,
        reason: `No eligible room of at least ${cabinMinStars} stars within ${lastRadius} km for this ${cabin.replace("_", " ")} booking`,
      });
    }
  }

  const beyondFirst = assignments.filter((a) => a.ring > 1).length;
  if (beyondFirst > 0) {
    warnings.push(
      `${beyondFirst} PNR(s) were placed beyond the 1st radius preference (${radii[0]} km)`,
    );
  }
  if (unallocated.length > 0) {
    warnings.push(
      `${unallocated.length} PNR(s) could not be placed within ${radii[radii.length - 1]} km and need manual handling`,
    );
  }

  const pnrsPerRing: Record<number, number> = {};
  for (let ring = 1; ring <= radii.length; ring++) pnrsPerRing[ring] = 0;
  for (const assignment of assignments) pnrsPerRing[assignment.ring] += 1;
  const sum = (pick: (a: EngineAssignment) => number) =>
    assignments.reduce((total, a) => total + pick(a), 0);
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const totalFees = assignments.reduce(
    (total, a) => mergeFees(total, a.bundle.fees),
    [] as FeeAmount[],
  );

  return {
    assignments,
    unallocated,
    rankings,
    warnings,
    summary: {
      roomCostUsd: round2(sum((a) => a.bundle.price)),
      feesPaidByAirline:
        mode === PayAtPropertyMode.AIRLINE_PAYS ? totalFees : [],
      feesPaidByPassengers:
        mode === PayAtPropertyMode.PASSENGER_PAYS ? totalFees : [],
      averageDistanceKm: assignments.length
        ? round2(sum((a) => a.distanceKm) / assignments.length)
        : 0,
      averageStars: assignments.length
        ? round2(sum((a) => a.stars) / assignments.length)
        : 0,
      pnrsPerRing,
      unallocated: unallocated.length,
    },
  };
}
