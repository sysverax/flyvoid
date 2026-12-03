import { Logger } from "winston";
import { HotelAllocationStatus } from "../entities/enums";

export interface RoomOccupancy {
  adults: number;
  children: number;
  childrenAges?: number[];
}

export interface AvailabilityRoomRate {
  hotelCode: string;
  hotelName: string;
  category: string;
  roomCode: string | null;
  roomName: string;
  boardCode: string | null;
  boardName: string;
  rateKey: string;
  rateType: string | null;
  netPrice: number;
  /** What the supplier actually charges us, when it differs from netPrice. */
  buyingPrice?: number;
  currency: string;
  allotment: number | null;
  adults: number;
  children: number;
  childrenAges: number[];
  cancellationPolicies: Array<{ amount: number; from: string }>;
  rateComments: string | null;
  paymentType: string | null;
  /** Multiroom order rate: the rooms booked as one order; prices are the order total. */
  rooms?: RoomOccupancy[];
  // Display-only details (admin hotel availability page); allocation ignores them.
  /** Guests the room sleeps, when the supplier says. */
  maxGuests?: number | null;
  /** Taxes already in the price. */
  taxesIncluded?: TaxAtProperty[];
  /** Taxes not in the price; the guest pays them at the hotel. */
  taxesAtProperty?: TaxAtProperty[];
  /** Penalty-free cancellation until this time, when the supplier gives it directly. */
  freeCancellationBefore?: string | null;
  /** Room amenities, e.g. "Wi-Fi", "Air conditioning". */
  features?: string[];
}

export interface AvailabilityHotel {
  hotelCode: string;
  hotelName: string;
  category: string;
  address: string;
  stars: number;
  rates: AvailabilityRoomRate[];
  /** Radius of the search ring that first found the hotel (config.hotelSearch.unit). */
  radius?: number;
  /** Supplier coordinates, when search returns them. */
  latitude?: number | null;
  longitude?: number | null;
}

/** Static hotel data from a supplier's content API, stored in our hotels table. */
export interface HotelStaticContent {
  hotelCode: string;
  name: string | null;
  starRating: number | null;
  /** Property type, e.g. hotel, apartment, hostel. */
  kind: string | null;
  address: string | null;
  postalCode: string | null;
  countryCode: string | null;
  /** False when the supplier reports the hotel closed or removed. */
  isActive: boolean;
  latitude: number | null;
  longitude: number | null;
  contact: {
    phones: Array<{ phoneNumber: string; phoneType: string }>;
    email: string | null;
  };
  website: string | null;
  imageUrl: string | null;
  amenities: string[];
  policies: HotelPolicies | null;
}

export interface TaxAtProperty {
  name: string;
  amount: number;
  currencyCode: string | null;
}

export interface HotelPolicies {
  checkInTime: string | null;
  checkOutTime: string | null;
  extraInfo: string | null;
  items: Array<{ category: string; details: string[] }>;
  raw?: Record<string, unknown> | null;
}

export interface HotelContentDetails {
  policies?: HotelPolicies | null;
  name?: string | null;
  starRating?: number | null;
  address: string | null;
  contact: {
    phones: Array<{ phoneNumber: string; phoneType: string }>;
    email: string | null;
  };
  latitude: number | null;
  longitude: number | null;
  distanceFromAirportKm: number | null;
  imageUrl: string | null;
  website: string | null;
  amenities: string[];
}

export interface HotelBookingRequest {
  firstName: string;
  lastName: string;
  bookingId: number;
  pnr: string;
  /** Booking contact (the airline's); suppliers that don't need it ignore it. */
  contactEmail?: string;
  contactPhone?: string;
  /** Called with the supplier order reference before the booking request is sent. */
  onSupplierOrderCreated?: (reference: string) => Promise<void>;
  /**
   * Webhook mode: waits for the supplier's booking webhook instead of polling
   * the booking status. Resolves "booked" / "failed", or null when no webhook
   * came within SUPPLIER_BOOKING_WAIT_MS.
   */
  awaitBookingWebhook?: (reference: string) => Promise<"booked" | "failed" | null>;
}

/** Longest live wait for a booking's final status after the booking request. */
export const SUPPLIER_BOOKING_WAIT_MS = 180_000;

/** Guest's passport country (ISO 3166-1 alpha-2); suppliers price by it. */
export interface SupplierSearchOptions {
  residency?: string | null;
  /** Search only this radius (in config.hotelSearch.unit) instead of widening from the default. */
  radius?: number;
  /**
   * Keep hotels whose rates have taxes payable at the hotel. Allocation used
   * to drop them (passengers must not pay); that filter is temporarily
   * disabled in the RateHawk provider, so they are kept either way.
   */
  includePayAtHotel?: boolean;
  /** Previews only: the search adds what it found here, to explain empty results. */
  stats?: SupplierSearchStats;
}

/** What one supplier search returned, before any of our filters. */
export interface SupplierSearchStats {
  /** Hotels the supplier returned. */
  supplierHotels: number;
  /** Of those, hotels with a tax payable at the hotel. */
  withTaxAtHotel: number;
}

/** Supplier-neutral result of re-validating a rate before booking. */
export interface HotelRateCheck {
  hotelCode: string;
  hotelName: string;
  category: string;
  address: string | null;
  checkInDate: string;
  checkOutDate: string;
  roomName: string;
  boardName: string;
  adults: number;
  children: number;
  netPrice: number;
  /** What the supplier actually charges us, when it differs from netPrice. */
  buyingPrice?: number;
  currency: string;
  cancellationPolicies: Array<{ amount: number; from: string }>;
  rateComments: string | null;
  /** True when the supplier re-priced the rate since search. */
  priceChanged: boolean;
  /** Key to pass to bookHotel instead of the search rate key (carries the validated rate). */
  bookingKey?: string;
  /** Taxes not included in the price; collected by the hotel from the guest. */
  taxesAtProperty?: TaxAtProperty[];
  /** Set when the rate books several rooms as one order; prices are the order total. */
  rooms?: Array<{ adults: number; children: number }>;
  /**
   * Set when the planned supplier offer was gone and another rate of the same
   * room was accepted within the allowed price increase.
   */
  replacement?: RateReplacement;
}

/** How a planned rate was re-found at booking time, or why it could not be. */
export interface RateReplacement {
  plannedRateKey: string;
  plannedPrice: number | null;
  /** Key of the offer actually booked; null when it was refused. */
  bookedRateKey: string | null;
  bookedPrice: number | null;
  currency: string | null;
  /** How the offer was found, e.g. room_group_and_meal, or none. */
  matchedBy: string;
  reason: RateReplacementReason;
}

export type RateReplacementReason =
  | "rematched_within_tolerance"
  | "above_tolerance"
  | "offer_gone";

/**
 * The planned offer cannot be booked as planned (gone, or the only matching
 * rate costs more than the allowed increase): the booking loop moves on to the
 * next candidate hotel. Nothing was booked.
 */
export class RateReplacementRejectedError extends Error {
  constructor(
    message: string,
    readonly replacement: RateReplacement,
  ) {
    super(message);
    this.name = "RateReplacementRejectedError";
  }
}

export interface HotelBookingResult {
  bookingReference: string;
  status: HotelAllocationStatus;
  hotelName: string;
  hotelAddress: string;
  checkInDate: string;
  checkOutDate: string;
  totalRooms: number;
  costPerRoom: number;
  price: number;
  buyingPrice: number;
  /** The supplier's own order number, when it gives one (RateHawk order_id). */
  supplierOrderId?: string;
}

/**
 * Thrown by a provider when a booking request may or may not have created a
 * reservation (lost response, timeout while the supplier is still working).
 * Callers must not retry blindly; check with the supplier first.
 */
export class HotelBookingOutcomeUnknownError extends Error {
  constructor(
    message: string,
    /** The reference to look the booking up by at the supplier, if any. */
    readonly supplierReference?: string,
  ) {
    super(message);
    this.name = "HotelBookingOutcomeUnknownError";
  }
}

/** The supplier refused the booking under its group booking rules (RateHawk unauthorized_group_booking); nothing was booked. */
export class HotelGroupBookingRestrictedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HotelGroupBookingRestrictedError";
  }
}

/** DI token for the active hotel supplier adapter (see hotel-providers/<supplier>/). */
export const HOTEL_PROVIDER = Symbol("HOTEL_PROVIDER");

// Contract every hotel supplier adapter implements — HotelAllocationService depends only on this.
export interface HotelProvider {
  searchNearbyHotelsWithOccupancies(
    airport: { iataCode: string; latitude: number; longitude: number },
    checkInDate: string,
    checkOutDate: string,
    occupancies: RoomOccupancy[],
    requestId: string,
    requestLogger: Logger,
    options?: SupplierSearchOptions,
  ): Promise<AvailabilityHotel[]>;

  /** Rates that book all rooms of a combination as one supplier order; suppliers without multiroom orders leave this out. */
  searchMultiRoomOrders?(
    airport: { iataCode: string; latitude: number; longitude: number },
    checkInDate: string,
    checkOutDate: string,
    combinations: RoomOccupancy[][],
    requestId: string,
    requestLogger: Logger,
    options?: SupplierSearchOptions,
  ): Promise<AvailabilityHotel[]>;

  getHotelContentDetails(
    hotelCode: string,
    requestId: string,
    requestLogger: Logger,
  ): Promise<HotelContentDetails | null>;

  /** Re-validates a rate (availability, price, cancellation) before booking. */
  checkRate(
    rateKey: string,
    requestId: string,
    options?: SupplierSearchOptions,
  ): Promise<HotelRateCheck>;

  /** Live reservation of a checked rate for one passenger booking. */
  bookHotel(
    bookingData: HotelBookingRequest,
    rateKey: string,
    paymentData: any,
    requestId: string,
  ): Promise<HotelBookingResult>;

  /** Current final status of one supplier order (by our booking reference). */
  checkBookingStatus?(
    reference: string,
    requestId: string,
  ): Promise<{ state: "booked" | "failed" | "processing"; code: string | null }>;

  /**
   * Static content for hotels, for storing in our hotels table ahead of use.
   * Suppliers without a content API leave this out and serve getHotelContentDetails.
   */
  fetchHotelsStaticContent?(
    hotelCodes: string[],
    requestId: string,
  ): Promise<HotelStaticContent[]>;

  /** Latest supplier order details for confirmed bookings (by our booking references). */
  getOrderInfo?(
    bookingReferences: string[],
    requestId: string,
  ): Promise<{ status: string | null; orders: unknown[] } | null>;
}
