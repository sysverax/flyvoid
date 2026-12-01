import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import * as crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import { Logger } from "winston";
import { config } from "../../../config/config";
import { LoggerService } from "../../../common/logger/logger.service";
import { HotelAllocationStatus } from "../../entities/enums";
import {
  AvailabilityHotel,
  AvailabilityRoomRate,
  HotelBookingOutcomeUnknownError,
  HotelGroupBookingRestrictedError,
  HotelContentDetails,
  HotelPolicies,
  TaxAtProperty,
  HotelProvider,
  HotelRateCheck,
  HotelStaticContent,
  RateReplacement,
  RateReplacementRejectedError,
  RoomOccupancy,
  SUPPLIER_BOOKING_WAIT_MS,
  SupplierSearchOptions,
} from "../hotel-provider.interface";

/**
 * Everything needed to re-find a search rate at booking time (search_hash is
 * not issued on our contract). rh2 keys also carry what tells one supplier
 * offer of a room from another (price, payment, cancellation, hashes), so two
 * offers of the same room never share a key. rh1 keys (room only) still decode.
 */
export interface RatehawkRateKey {
  hid: number;
  checkin: string;
  checkout: string;
  adults: number;
  childrenAges: number[];
  roomName?: string | null;
  meal?: string | null;
  roomGroup?: string | null;
  /** Multiroom order: each room's guests in booking order (adults/childrenAges are then totals). */
  rooms?: Array<{ adults: number; childrenAges: number[] }>;
  /** rh2: the offer's shown net price for the stay (the planned price). */
  netPrice?: number;
  currency?: string | null;
  paymentType?: string | null;
  freeCancellationBefore?: string | null;
  /** rh2: ETG hashes of the offer, when the search returned them; only used to re-find it. */
  matchHash?: string | null;
  bookHash?: string | null;
  /** rh2: set only when rows would otherwise share a key (1, 2, ... by price, then supplier order). */
  seq?: number;
}

export type DecodedRateKey = RatehawkRateKey & { version: 1 | 2 };

/**
 * Same shape as HotelbedsProvider.bookHotel's input, plus the contact ETG
 * requires on every booking (the airline's) and the optional end-user IP.
 */
interface RatehawkBookingRequest {
  firstName: string;
  lastName: string;
  bookingId: number;
  pnr: string;
  contactEmail?: string;
  contactPhone?: string;
  userIp?: string;
  onSupplierOrderCreated?: (reference: string) => Promise<void>;
  awaitBookingWebhook?: (reference: string) => Promise<"booked" | "failed" | null>;
}

/** Same shape as HotelbedsProvider.bookHotel's result, plus ETG's order number. */
interface RatehawkBookingResult {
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
  supplierOrderId: string;
}

/** Logger shape shared by a request's winston logger and the LoggerService adapter. */
interface RhLogger {
  debug(message: string, meta?: Record<string, unknown>): unknown;
  info(message: string, meta?: Record<string, unknown>): unknown;
  warn(message: string, meta?: Record<string, unknown>): unknown;
  error(message: string, meta?: Record<string, unknown>): unknown;
}

interface RatehawkEnvelope<T> {
  status: string;
  error: string | null;
  data: T;
}

export class RatehawkApiError extends Error {
  constructor(
    readonly endpoint: string,
    readonly httpStatus: number,
    readonly code: string | null,
    readonly body: string,
  ) {
    super(
      `RateHawk ${endpoint} failed (HTTP ${httpStatus}${code ? `, ${code}` : ""}): ${body.slice(0, 500)}`,
    );
  }
}

/** Client-side mirror of ETG's per-key limits so bursts queue instead of failing with endpoint_exceeded_limit. */
class SlidingWindowLimiter {
  private stamps: number[] = [];
  private chain: Promise<void> = Promise.resolve();
  private blockedUntil = 0;

  constructor(
    private max: number,
    private windowMs: number,
  ) {}

  get window(): number {
    return this.windowMs;
  }

  update(max: number, windowMs: number): void {
    this.max = max;
    this.windowMs = windowMs;
  }

  /** ETG said the limit is used up: hold every queued call until the window resets. */
  pauseFor(ms: number): void {
    this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms);
  }

  acquire(): Promise<void> {
    const turn = this.chain.then(async () => {
      for (;;) {
        const now = Date.now();
        if (now < this.blockedUntil) {
          await new Promise((r) => setTimeout(r, this.blockedUntil - now));
          continue;
        }
        this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
        if (this.stamps.length < this.max) {
          this.stamps.push(now);
          return;
        }
        await new Promise((r) =>
          setTimeout(r, this.windowMs - (now - this.stamps[0]) + 50),
        );
      }
    });
    this.chain = turn.catch(() => undefined);
    return turn;
  }
}

/** Room-only keys from before rh2; decoded for old plans, bookings and manual calls, never written. */
const RATE_KEY_PREFIX_V1 = "rh1.";
/** One key per supplier offer. */
const RATE_KEY_PREFIX = "rh2.";

/**
 * Gives every rate of one hotel its own rh2 key. Rows whose key fields are
 * all equal get seq 1, 2, ... in a fixed order (price, then supplier order),
 * so the same search always produces the same keys, and each row keeps its own
 * allotment. Returns the keys in input order and how many rows needed a seq.
 */
export function assignUniqueRateKeys(
  keys: RatehawkRateKey[],
  encode: (key: RatehawkRateKey) => string,
): { rateKeys: string[]; collisions: number } {
  const groups = new Map<string, number[]>();
  keys.forEach((key, index) => {
    const base = encode(key);
    const group = groups.get(base) ?? [];
    group.push(index);
    groups.set(base, group);
  });
  const rateKeys = new Array<string>(keys.length);
  let collisions = 0;
  for (const [base, indexes] of groups) {
    if (indexes.length === 1) {
      rateKeys[indexes[0]] = base;
      continue;
    }
    collisions += indexes.length;
    const ordered = [...indexes].sort(
      (a, b) => (keys[a].netPrice ?? 0) - (keys[b].netPrice ?? 0) || a - b,
    );
    ordered.forEach((index, position) => {
      rateKeys[index] = encode({ ...keys[index], seq: position + 1 });
    });
  }
  return { rateKeys, collisions };
}
const CONTENT_API_PREFIX = "content/";
const PREBOOKED_KEY_PREFIX = "rhpb1.";
const LANGUAGE = "en";

const MEAL_NAMES: Record<string, string> = {
  nomeal: "Room Only",
  breakfast: "Breakfast",
  "breakfast-buffet": "Breakfast Buffet",
  "continental-breakfast": "Continental Breakfast",
  "american-breakfast": "American Breakfast",
  "english-breakfast": "English Breakfast",
  "half-board": "Half Board",
  "full-board": "Full Board",
  "all-inclusive": "All Inclusive",
  dinner: "Dinner",
  lunch: "Lunch",
};

@Injectable()
export class RatehawkProvider implements HotelProvider, OnModuleInit {
  private readonly context = "RatehawkProvider";
  // RateHawk uses RATEHAWK_USER_ID (API key ID) + RATEHAWK_API_KEY (access token).
  private readonly keyId = config.hotelProvider.ratehawk.userId;
  private readonly apiKey = config.hotelProvider.ratehawk.apiKey;
  private readonly useSandbox = config.hotelProvider.useSandbox;
  private readonly bookingConfirmationEmail = config.bookingConfirmationEmail;
  private readonly apiRoot = config.hotelProvider.useSandbox
    ? "https://api-sandbox.ratehawk.com/api/"
    : "https://api.ratehawk.com/api/";
  private readonly baseUrl = `${this.apiRoot}b2b/v3/`;

  private readonly maxConcurrency = 3;
  private readonly maxAttempts = 3; // 1 initial try + 2 retries
  private readonly retryBaseMs = 1000;
  private readonly requestTimeoutMs = 30000;
  // booking/finish can run long on the supplier side; aborting early loses the call.
  private readonly bookingFinishTimeoutMs = 120000;
  private readonly bookingFormTimeoutMs = 60000;
  private readonly bookingStatusPollMs = 2500;
  private readonly geoHotelsLimit = 1000;
  private readonly bookingStatusTimeoutMs = SUPPLIER_BOOKING_WAIT_MS;
  private static readonly RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
  private static readonly RETRYABLE_ERRORS = new Set([
    "timeout",
    "unknown",
    "endpoint_exceeded_limit",
  ]);
  // booking/finish/status errors that prove the order was not booked. Other
  // errors (credentials, limits, lock, order_not_found...) say nothing about it.
  private static readonly BOOKING_FAILED_ERRORS = new Set([
    "soldout",
    "book_limit",
    "provider",
    "block",
    "charge",
    "3ds",
    "booking_finish_did_not_succeed",
  ]);

  // Defaults from the sandbox /overview/ response; refreshed from /overview/ on init.
  private readonly limiters = new Map<string, SlidingWindowLimiter>(
    (
      [
        ["search/serp/geo/", 10, 60],
        ["search/hp/", 10, 60],
        ["content/v1/hotel_content_by_ids/", 1200, 60],
        ["hotel/prebook/", 30, 60],
        ["hotel/order/booking/form/", 30, 60],
        ["hotel/order/booking/finish/", 30, 60],
        ["hotel/order/booking/finish/status/", 30, 60],
        ["hotel/order/cancel/", 30, 60],
        ["hotel/order/info/", 30, 60],
      ] as const
    ).map(([endpoint, requests, seconds]) => [
      endpoint,
      new SlidingWindowLimiter(requests, seconds * 1000),
    ]),
  );

  // Dev-only mirror of hotelbeds-cache: raw per-occupancy search responses,
  // read when config.hotelSearch.isAllowSearchAPI is false.
  private readonly occupancyCacheDir = path.join(
    process.cwd(),
    "ratehawk-cache",
  );

  constructor(private readonly logger: LoggerService) {}

  async onModuleInit(): Promise<void> {
    if (!this.hasCredentials()) {
      this.logger.warn("RateHawk credentials not configured.", this.context);
      return;
    }
    void this.refreshRateLimits();
  }

  // ---------------------------------------------------------------- HTTP

  private hasCredentials(): boolean {
    return !!this.keyId && !!this.apiKey;
  }

  /** Production bookings must carry Flyverax's booking confirmation email, never the airline's (B2B prices). */
  private assertBookingConfirmationEmail(): void {
    if (!this.useSandbox && !this.bookingConfirmationEmail) {
      throw new ServiceUnavailableException(
        "BOOKING_CONFIRMATION_EMAIL is not configured; RateHawk bookings are disabled",
      );
    }
  }

  private assertCredentials(requestLogger?: RhLogger): void {
    if (!this.hasCredentials()) {
      requestLogger?.warn("RateHawk credentials not configured.", {
        context: this.context,
      });
      throw new ServiceUnavailableException(
        "RateHawk API credentials not configured",
      );
    }
  }

  /** LoggerService as an RhLogger, for calls made outside a request's winston logger. */
  private logFor(requestId?: string): RhLogger {
    return {
      debug: (message, meta) =>
        this.logger.debug(message, this.context, requestId, meta),
      info: (message, meta) =>
        this.logger.info(message, this.context, requestId, meta),
      warn: (message, meta) =>
        this.logger.warn(message, this.context, requestId, meta),
      error: (message, meta) =>
        this.logger.error(message, this.context, requestId, meta),
    };
  }

  /** Network failure, 5xx, or ETG's timeout/unknown codes: outcome unknown, safe to re-check. */
  private isTransient(error: unknown): boolean {
    return (
      error instanceof RatehawkApiError &&
      (error.httpStatus === 0 ||
        error.httpStatus >= 500 ||
        RatehawkProvider.RETRYABLE_ERRORS.has(error.code ?? ""))
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private backoffMs(attempt: number): number {
    return (
      this.retryBaseMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 250)
    );
  }

  /** ETG's Retry-After when given, otherwise one full limit window (60s on every endpoint). */
  private rateLimitWaitMs(
    retryAfter: string | null,
    limiter: SlidingWindowLimiter | undefined,
  ): number {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000 + 250;
    return (limiter?.window ?? 60000) + 250;
  }

  private authHeader(): string {
    return `Basic ${Buffer.from(`${this.keyId}:${this.apiKey}`).toString("base64")}`;
  }

  /**
   * One ETG call returning the raw `{status, error, data}` envelope. Retries
   * network errors, 429/5xx and the transient `timeout`/`unknown`/
   * `endpoint_exceeded_limit` codes only when `retry` is set — booking calls
   * are not idempotent and handle those codes themselves.
   */
  private async request<T>(
    endpoint: string,
    body: unknown,
    requestLogger: RhLogger | undefined,
    {
      retry = true,
      method = "POST" as "POST" | "GET",
      timeoutMs = this.requestTimeoutMs,
    } = {},
  ): Promise<RatehawkEnvelope<T>> {
    const log = requestLogger ?? this.logFor();
    const url = endpoint.startsWith(CONTENT_API_PREFIX)
      ? `${this.apiRoot}${endpoint}`
      : `${this.baseUrl}${endpoint}`;
    const attempts = retry ? this.maxAttempts : 1;
    const limiter = this.limiters.get(endpoint);
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      await limiter?.acquire();
      log.debug(`Calling RateHawk ${endpoint}`, {
        context: this.context,
        method,
        attempt,
        payload: body,
      });

      let response: Awaited<ReturnType<typeof fetch>>;
      try {
        response = await fetch(url, {
          method,
          headers: {
            Authorization: this.authHeader(),
            Accept: "application/json",
            ...(method === "POST"
              ? { "Content-Type": "application/json" }
              : {}),
          },
          ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (networkError: any) {
        lastError = new RatehawkApiError(
          endpoint,
          0,
          "network",
          networkError?.message ?? String(networkError),
        );
        log.error(`RateHawk ${endpoint} call failed`, {
          context: this.context,
          attempt,
          error: lastError.message,
        });
        if (attempt < attempts) {
          await this.sleep(this.backoffMs(attempt));
          continue;
        }
        break;
      }

      const text = await response.text();
      let envelope: RatehawkEnvelope<T> | null = null;
      try {
        envelope = JSON.parse(text);
      } catch {
        envelope = null;
      }

      const code = envelope?.error ?? null;
      const rateLimited =
        response.status === 429 || code === "endpoint_exceeded_limit";
      // Booking calls (retry off) get the envelope and handle the code themselves.
      if (response.ok && envelope && !(retry && rateLimited)) {
        return envelope;
      }

      lastError = new RatehawkApiError(endpoint, response.status, code, text);
      const willRetry =
        attempt < attempts &&
        (rateLimited ||
          RatehawkProvider.RETRYABLE_STATUS.has(response.status) ||
          (!!code && RatehawkProvider.RETRYABLE_ERRORS.has(code)));
      // A short backoff lands in the same exhausted window, so wait it out.
      const waitMs = rateLimited
        ? this.rateLimitWaitMs(response.headers.get("retry-after"), limiter)
        : this.backoffMs(attempt);
      if (rateLimited) limiter?.pauseFor(waitMs);

      // Only place the full ETG status + body is logged.
      log.error(`RateHawk ${endpoint} returned an error response`, {
        context: this.context,
        status: response.status,
        error: code,
        attempt,
        body: text,
        willRetry,
        ...(rateLimited ? { rateLimitWaitMs: waitMs } : {}),
      });

      if (!willRetry) break;
      await this.sleep(waitMs);
    }

    throw lastError ?? new RatehawkApiError(endpoint, 0, null, "unknown error");
  }

  /** Like `request`, but anything other than `status: "ok"` is an error. */
  private async call<T>(
    endpoint: string,
    body: unknown,
    requestLogger: RhLogger | undefined,
    options?: { retry?: boolean; method?: "POST" | "GET"; timeoutMs?: number },
  ): Promise<T> {
    const envelope = await this.request<T>(
      endpoint,
      body,
      requestLogger,
      options,
    );
    if (envelope.status !== "ok") {
      if (
        options?.retry !== false &&
        envelope.error &&
        RatehawkProvider.RETRYABLE_ERRORS.has(envelope.error)
      ) {
        // transient code in a 200 body: one more go through the retrying path
        const again = await this.request<T>(
          endpoint,
          body,
          requestLogger,
          options,
        );
        if (again.status === "ok") return again.data;
        throw new RatehawkApiError(
          endpoint,
          200,
          again.error,
          JSON.stringify(again),
        );
      }
      throw new RatehawkApiError(
        endpoint,
        200,
        envelope.error,
        JSON.stringify(envelope),
      );
    }
    return envelope.data;
  }

  /** Pulls this key's real limits from /overview/ so the limiters match the contract. */
  private async refreshRateLimits(): Promise<void> {
    try {
      const endpoints = await this.call<
        Array<{
          endpoint: string;
          is_limited: boolean;
          requests_number: number;
          seconds_number: number;
        }>
      >("overview/", undefined, undefined, { method: "GET" });
      for (const entry of endpoints ?? []) {
        const key = `${entry.endpoint.replace(/^api\/b2b\/v3\//, "").replace(/\/?$/, "/")}`;
        const limiter = this.limiters.get(key);
        if (limiter && entry.requests_number > 0 && entry.seconds_number > 0) {
          limiter.update(entry.requests_number, entry.seconds_number * 1000);
        }
      }
    } catch (error: any) {
      this.logger.warn(
        `Could not refresh RateHawk rate limits: ${error?.message}`,
        this.context,
      );
    }
  }

  // ------------------------------------------------------------ helpers

  private occupancyKey(occupancy: RoomOccupancy): string {
    const ages = (occupancy.childrenAges ?? []).join("-");
    return `${occupancy.adults}_${occupancy.children}_${ages}`;
  }

  private guestListKey(rooms: RoomOccupancy[]): string {
    return rooms.map((room) => this.occupancyKey(room)).join("+");
  }

  /** Larger rooms first, so a combination is always searched and booked in the same room order. */
  private orderedRooms(rooms: RoomOccupancy[]): RoomOccupancy[] {
    return [...rooms].sort(
      (a, b) =>
        b.adults - a.adults ||
        b.children - a.children ||
        this.occupancyKey(a).localeCompare(this.occupancyKey(b)),
    );
  }

  /** Each room's guests of a rate key, in booking order. */
  private keyRooms(
    key: RatehawkRateKey,
  ): Array<{ adults: number; childrenAges: number[] }> {
    return key.rooms?.length
      ? key.rooms
      : [{ adults: key.adults, childrenAges: key.childrenAges }];
  }

  /** ETG takes one age per child (0-17); pad missing ages like the Hotelbeds adapter does. */
  private childrenAgesFor(occupancy: RoomOccupancy): number[] {
    const count = Number(occupancy.children ?? 0);
    const ages = (occupancy.childrenAges ?? []).filter(
      (age) => Number.isFinite(age) && age >= 0 && age <= 17,
    );
    return Array.from({ length: count }, (_, i) => ages[i] ?? 6);
  }

  private guestsFor(rooms: RoomOccupancy[]) {
    return rooms.map((occupancy) => ({
      adults: Number(occupancy.adults),
      children: this.childrenAgesFor(occupancy),
    }));
  }

  /** ETG expects a lowercase ISO 3166-1 alpha-2 code ("us"). */
  private residencyFor(options?: SupplierSearchOptions): string | null {
    return options?.residency?.toLowerCase() || null;
  }

  private radiusInMeters(radius: number): number {
    const unit = String(config.hotelSearch.unit).toLowerCase();
    const meters =
      unit === "mi" ? radius * 1609.34 : unit === "m" ? radius : radius * 1000;
    return Math.min(70000, Math.max(1, Math.round(meters)));
  }

  private async mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    worker: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    let aborted = false;
    const runnerCount = Math.max(1, Math.min(limit, items.length));
    const runners = Array.from({ length: runnerCount }, async () => {
      while (!aborted && next < items.length) {
        const index = next++;
        try {
          results[index] = await worker(items[index], index);
        } catch (error) {
          aborted = true;
          throw error;
        }
      }
    });
    await Promise.all(runners);
    return results;
  }

  encodeRateKey(key: RatehawkRateKey): string {
    return (
      RATE_KEY_PREFIX + Buffer.from(JSON.stringify(key)).toString("base64url")
    );
  }

  private encodePrebookedKey(prebooked: {
    key: RatehawkRateKey;
    bookHash: string;
    payment: any;
  }): string {
    const payment = prebooked.payment
      ? {
          amount: prebooked.payment.amount,
          commission_info: {
            show: { amount_net: prebooked.payment.commission_info?.show?.amount_net },
            charge: { amount_net: prebooked.payment.commission_info?.charge?.amount_net },
          },
        }
      : null;
    return (
      PREBOOKED_KEY_PREFIX +
      Buffer.from(
        JSON.stringify({ key: prebooked.key, bookHash: prebooked.bookHash, payment }),
      ).toString("base64url")
    );
  }

  private decodePrebookedKey(bookingKey: string): {
    key: RatehawkRateKey;
    bookHash: string;
    payment: any;
    priceChanged: boolean;
  } {
    try {
      const decoded = JSON.parse(
        Buffer.from(
          bookingKey.slice(PREBOOKED_KEY_PREFIX.length),
          "base64url",
        ).toString("utf-8"),
      );
      if (!decoded?.key || !decoded?.bookHash) {
        throw new Error("missing fields");
      }
      return { ...decoded, priceChanged: false };
    } catch {
      throw new BadRequestException("Malformed RateHawk booking key");
    }
  }

  /** Decodes rh2 keys and, read-only, the older room-only rh1 keys. */
  decodeRateKey(rateKey: string): DecodedRateKey {
    const version = rateKey?.startsWith(RATE_KEY_PREFIX)
      ? 2
      : rateKey?.startsWith(RATE_KEY_PREFIX_V1)
        ? 1
        : null;
    if (!version) {
      throw new BadRequestException("Not a RateHawk rateKey");
    }
    try {
      const key = JSON.parse(
        Buffer.from(rateKey.slice(4), "base64url").toString("utf-8"),
      );
      return { ...key, version };
    } catch {
      throw new BadRequestException("Malformed RateHawk rateKey");
    }
  }

  /** Airline-paid stays book against our B2B deposit; card/pay-at-hotel only as a fallback. */
  private pickPaymentType(paymentTypes: any[] | undefined): any | null {
    if (!Array.isArray(paymentTypes) || paymentTypes.length === 0) return null;
    return paymentTypes.find((p) => p?.type === "deposit") ?? paymentTypes[0];
  }

  /**
   * ETG prices each payment type twice (commission_info): `show` is what we
   * calculate and display with, `charge` is what ETG takes from our deposit.
   * Net = without ETG's commission. Falls back to `amount` when absent.
   */
  private netAmounts(payment: any): { shown: number; charged: number } {
    const fallback = Number(payment?.amount ?? 0);
    const pick = (value: unknown) =>
      value === undefined || value === null || value === "" ||
      !Number.isFinite(Number(value))
        ? fallback
        : Number(value);
    return {
      shown: pick(payment?.commission_info?.show?.amount_net),
      charged: pick(payment?.commission_info?.charge?.amount_net),
    };
  }

  private categoryFor(stars: number): string {
    return stars > 0 ? `${stars} STARS` : "Unrated";
  }

  /**
   * Search results carry no hotel name, only the slug `id`
   * ("maison_privee_frond_villa_d"), so use a title-cased version of it.
   * Booked hotels get the exact name from the Content API.
   */
  private nameFromSlug(id: unknown, hid: number): string {
    const words = String(id ?? "")
      .split("_")
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
    return words.length ? words.join(" ") : `Hotel ${hid}`;
  }

  private mealName(meal: string | undefined): string {
    if (!meal) return "Room Only";
    return (
      MEAL_NAMES[meal] ??
      meal
        .split("-")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ")
    );
  }

  /** Taxes ETG says are payable at the hotel must be shown to the guest. */
  private taxesAtProperty(payment: any): TaxAtProperty[] {
    return this.taxesWhere(payment, false);
  }

  /** ETG taxes already included in the rate price (included_by_supplier) or not. */
  private taxesWhere(payment: any, included: boolean): TaxAtProperty[] {
    const taxes = Array.isArray(payment?.tax_data?.taxes)
      ? payment.tax_data.taxes
      : [];
    return taxes
      .filter((tax: any) => tax && tax.included_by_supplier === included)
      .map((tax: any) => ({
        name: this.humanize(String(tax.name ?? "tax")),
        amount: Number(tax.amount ?? 0),
        currencyCode: tax.currency_code ? String(tax.currency_code) : null,
      }))
      .filter((tax: TaxAtProperty) => Number.isFinite(tax.amount));
  }

  /** Passengers must not pay the hotel themselves: true when any of the hotel's rates has a tax payable there. */
  private chargesAtProperty(hotel: any): boolean {
    return (hotel?.rates ?? []).some((rate: any) =>
      (rate.payment_options?.payment_types ?? []).some(
        (payment: any) => this.taxesAtProperty(payment).length > 0,
      ),
    );
  }

  /**
   * Diagnostics: with RATEHAWK_DEBUG_HID set to a hotel id, logs that hotel's
   * raw search (SERP) response once per search, with which hash fields its
   * rates carry. Off by default.
   */
  private logSearchHashes(hotel: any, hid: number): void {
    const debugHid = Number(config.hotelProvider.ratehawk.debugHid);
    if (!debugHid || debugHid !== hid) return;
    const rates: any[] = hotel?.rates ?? [];
    const present = (field: string) =>
      rates.filter((rate) => rate?.[field] != null && rate[field] !== "").length;
    this.logger.info(
      `RateHawk raw search response for hotel ${hid}`,
      this.context,
      undefined,
      {
        hid,
        rates: rates.length,
        rateFields: Object.keys(rates[0] ?? {}).filter((key) => key !== "__rooms"),
        matchHash: present("match_hash"),
        bookHash: present("book_hash"),
        searchHash: present("search_hash"),
        distinctMatchHash: new Set(rates.map((rate) => rate?.match_hash)).size,
        raw: { ...hotel, rates: rates.map(({ __rooms, ...rate }) => rate) },
      },
    );
  }

  private taxComments(payment: any): string | null {
    const taxes = Array.isArray(payment?.tax_data?.taxes)
      ? payment.tax_data.taxes
      : [];
    const atHotel = taxes
      .filter((tax: any) => tax && tax.included_by_supplier === false)
      .map((tax: any) =>
        `${tax.name ?? "tax"}: ${tax.amount} ${tax.currency_code ?? ""}`.trim(),
      );
    return atHotel.length ? `Payable at hotel - ${atHotel.join("; ")}` : null;
  }

  private async fetchHotelContentByIds(
    hids: number[],
    requestLogger?: RhLogger,
  ): Promise<any[]> {
    const data = await this.call<any>(
      "content/v1/hotel_content_by_ids/",
      { hids, language: LANGUAGE },
      requestLogger,
    );
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.hotels)) return data.hotels;
    return [];
  }

  /** Raw ETG hotels whose rates are tagged with the rooms they were searched for. */
  private tagRates(hotels: any[], rooms: RoomOccupancy[]): any[] {
    return (hotels ?? []).map((hotel) => ({
      ...hotel,
      rates: (hotel.rates ?? []).map((rate: any) => ({
        ...rate,
        __rooms: rooms,
      })),
    }));
  }

  private normalizeAvailabilityHotels(
    rawHotels: any[],
    checkin: string,
    checkout: string,
    includePayAtHotel = false,
  ): AvailabilityHotel[] {
    return rawHotels
      // TEMPORARILY DISABLED: hotels whose rates have taxes payable at the
      // hotel are kept (the taxes stay on each rate as taxesAtProperty).
      // To drop them again, restore this filter and the two checks that
      // reject them before booking (prebookRate here, attemptHotelBooking in
      // hotel-allocation.service.ts).
      // .filter(
      //   (hotel: any) => includePayAtHotel || !this.chargesAtProperty(hotel),
      // )
      .map((hotel: any) => {
        const hid = Number(hotel.hid);
        // Stars and the real name come from our hotels table (Content API), not search.
        const stars = 0;
        const hotelCode = String(hid);
        const hotelName = this.nameFromSlug(hotel.id, hid);
        const category = this.categoryFor(stars);

        const keyed = (hotel.rates ?? [])
          .map((rate: any) => {
            const rooms: RoomOccupancy[] = rate.__rooms;
            const keyRooms = rooms.map((room) => ({
              adults: Number(room.adults),
              childrenAges: this.childrenAgesFor(room),
            }));
            const adults = keyRooms.reduce((sum, room) => sum + room.adults, 0);
            const childrenAges = keyRooms.flatMap((room) => room.childrenAges);
            const payment = this.pickPaymentType(
              rate.payment_options?.payment_types,
            );
            if (!payment) return null;
            const policies = payment.cancellation_penalties?.policies ?? [];
            const netPrice = this.netAmounts(payment).shown;
            const currency = String(
              payment.show_currency_code ?? payment.currency_code ?? config.currency,
            );
            const freeCancellationBefore = payment.cancellation_penalties
              ?.free_cancellation_before
              ? String(payment.cancellation_penalties.free_cancellation_before)
              : null;
            const key: RatehawkRateKey = {
              hid,
              checkin,
              checkout,
              adults,
              childrenAges,
              roomName: rate.room_name ? String(rate.room_name) : null,
              meal: rate.meal ? String(rate.meal) : null,
              roomGroup: this.roomGroupSignature(rate.rg_ext),
              ...(rooms.length > 1 ? { rooms: keyRooms } : {}),
              netPrice,
              currency,
              paymentType: payment.type ? String(payment.type) : null,
              freeCancellationBefore,
              matchHash: rate.match_hash ? String(rate.match_hash) : null,
              bookHash: rate.book_hash ? String(rate.book_hash) : null,
            };
            const normalized = {
              hotelCode,
              hotelName,
              category,
              roomCode: rate.room_data_trans?.main_room_type
                ? String(rate.room_data_trans.main_room_type)
                : null,
              roomName: String(rate.room_name ?? "Unknown Room"),
              boardCode: rate.meal ? String(rate.meal) : null,
              boardName: this.mealName(rate.meal),
              // Set below, once every rate of the hotel is known.
              rateKey: "",
              // ETG rates always need a hotelpage + prebook before booking.
              rateType: "RECHECK",
              // Calculations use the show net; the charge net is our cost (buyingPrice).
              netPrice,
              buyingPrice: this.netAmounts(payment).charged,
              currency,
              allotment:
                rate.allotment !== undefined && rate.allotment !== null
                  ? Number(rate.allotment)
                  : null,
              adults,
              children: childrenAges.length,
              childrenAges,
              cancellationPolicies: policies
                .filter(
                  (policy: any) =>
                    Number(policy.amount_show ?? policy.amount_charge ?? 0) > 0,
                )
                .map((policy: any) => ({
                  amount: Number(
                    policy.amount_show ?? policy.amount_charge ?? 0,
                  ),
                  from: String(policy.start_at ?? new Date().toISOString()),
                })),
              rateComments: this.taxComments(payment),
              paymentType: payment.type ? String(payment.type) : null,
              ...(rooms.length > 1 ? { rooms } : {}),
              // ETG rg_ext.capacity: guests the room sleeps (0 = unknown).
              maxGuests: Number(rate.rg_ext?.capacity) > 0
                ? Number(rate.rg_ext.capacity)
                : null,
              taxesIncluded: this.taxesWhere(payment, true),
              taxesAtProperty: this.taxesAtProperty(payment),
              freeCancellationBefore,
              features: (Array.isArray(rate.amenities_data)
                ? rate.amenities_data
                : []
              ).map((amenity: unknown) => this.humanize(String(amenity))),
            } satisfies AvailabilityRoomRate;
            return { key, rate: normalized };
          })
          .filter(
            (
              entry: { key: RatehawkRateKey; rate: AvailabilityRoomRate } | null,
            ): entry is { key: RatehawkRateKey; rate: AvailabilityRoomRate } =>
              !!entry,
          );

        this.logSearchHashes(hotel, hid);
        // One key per offer: two offers of the same room must never share a
        // key (stock, prices and bookings are all looked up by it).
        const { rateKeys, collisions } = assignUniqueRateKeys(
          keyed.map((entry: { key: RatehawkRateKey }) => entry.key),
          (key) => this.encodeRateKey(key),
        );
        if (collisions > 0) {
          this.logger.error(
            `RateHawk hotel ${hid}: ${collisions} rate(s) had identical rate keys; kept all of them with a sequence number`,
            this.context,
            undefined,
            { hid, collisions },
          );
        }
        const rates: AvailabilityRoomRate[] = keyed.map(
          (entry: { rate: AvailabilityRoomRate }, index: number) => ({
            ...entry.rate,
            rateKey: rateKeys[index],
          }),
        );

        return {
          hotelCode,
          hotelName,
          category,
          // Address is only needed for selected hotels (getHotelContentDetails).
          address: "Near Airport",
          stars,
          rates,
        };
      })
      .filter((hotel) => hotel.rates.length > 0);
  }

  // ------------------------------------------------------------- search

  private async searchGeo(
    airport: { latitude: number; longitude: number },
    radius: number,
    checkin: string,
    checkout: string,
    rooms: RoomOccupancy[],
    requestLogger: Logger,
    residency: string | null,
  ): Promise<any[]> {
    const data = await this.call<{ hotels?: any[] }>(
      "search/serp/geo/",
      {
        checkin,
        checkout,
        language: LANGUAGE,
        guests: this.guestsFor(rooms),
        ...(residency ? { residency } : {}),
        currency: config.currency,
        latitude: Number(airport.latitude),
        longitude: Number(airport.longitude),
        radius: this.radiusInMeters(radius),
        hotels_limit: this.geoHotelsLimit,
      },
      requestLogger,
    );
    return data?.hotels ?? [];
  }

  async searchNearbyHotelsWithOccupancies(
    airport: { iataCode: string; latitude: number; longitude: number },
    checkInDate: string,
    checkOutDate: string,
    occupancies: RoomOccupancy[],
    requestId: string,
    requestLogger: Logger,
    options?: SupplierSearchOptions,
  ): Promise<AvailabilityHotel[]> {
    if (!occupancies.length) {
      throw new BadRequestException(
        "At least one occupancy is required for hotel availability search",
      );
    }
    return this.searchGuestLists(
      airport,
      checkInDate,
      checkOutDate,
      occupancies.map((occupancy) => [occupancy]),
      requestLogger,
      options,
    );
  }

  // HotelProvider.searchMultiRoomOrders — one serp/geo call per combination, all rooms in `guests`.
  async searchMultiRoomOrders(
    airport: { iataCode: string; latitude: number; longitude: number },
    checkInDate: string,
    checkOutDate: string,
    combinations: RoomOccupancy[][],
    requestId: string,
    requestLogger: Logger,
    options?: SupplierSearchOptions,
  ): Promise<AvailabilityHotel[]> {
    // ETG multiroom search takes 2 to 9 rooms per request.
    if (
      !combinations.length ||
      combinations.some((rooms) => rooms.length < 2 || rooms.length > 9)
    ) {
      throw new BadRequestException(
        "A multiroom search needs 2 to 9 rooms per combination",
      );
    }
    return this.searchGuestLists(
      airport,
      checkInDate,
      checkOutDate,
      combinations.map((rooms) => this.orderedRooms(rooms)),
      requestLogger,
      options,
    );
  }

  /** One serp/geo search per guest list (one entry per room), widening the radius for lists with no hotels. */
  private async searchGuestLists(
    airport: { iataCode: string; latitude: number; longitude: number },
    checkInDate: string,
    checkOutDate: string,
    guestLists: RoomOccupancy[][],
    requestLogger: Logger,
    options?: SupplierSearchOptions,
  ): Promise<AvailabilityHotel[]> {
    const dedupedLists = Array.from(
      new Map(
        guestLists.map((rooms) => [this.guestListKey(rooms), rooms]),
      ).values(),
    );
    if (!config.hotelSearch.isAllowSearchAPI) {
      return await this.searchGuestListsFromJson(
        airport,
        checkInDate,
        checkOutDate,
        dedupedLists,
        requestLogger,
      );
    }
    this.assertCredentials(requestLogger);

    const mergedByHid = new Map<number, any>();
    const merge = (rooms: RoomOccupancy[], hotels: any[]) => {
      for (const hotel of this.tagRates(hotels, rooms)) {
        const hid = Number(hotel?.hid);
        if (!hid) continue;
        const existing = mergedByHid.get(hid);
        if (!existing) mergedByHid.set(hid, hotel);
        else
          existing.rates = [...(existing.rates ?? []), ...(hotel.rates ?? [])];
      }
    };

    const residency = this.residencyFor(options);
    requestLogger.info("Fetching hotel availability from RateHawk API", {
      context: this.context,
      airportCode: airport.iataCode,
      occupancyCount: dedupedLists.length,
      residency,
      useSandbox: this.useSandbox,
    });

    try {
      const defaultRadius = options?.radius ?? config.hotelSearch.defaultRadius;
      const maxRadius =
        options?.radius ??
        Math.max(defaultRadius, config.hotelSearch.maxRadius);

      // One serp/geo call per guest list; the client-side limiter queues them
      // within the endpoint's per-minute limit.
      let stillMissing = dedupedLists;
      for (
        let radius = defaultRadius;
        radius <= maxRadius && stillMissing.length > 0;
        radius += 10
      ) {
        const lists = stillMissing;
        const found = await this.mapWithConcurrency(
          lists,
          this.maxConcurrency,
          (rooms) =>
            this.searchGeo(
              airport,
              radius,
              checkInDate,
              checkOutDate,
              rooms,
              requestLogger,
              residency,
            ),
        );
        const nextMissing: RoomOccupancy[][] = [];
        found.forEach((hotels, i) => {
          if (hotels.length) merge(lists[i], hotels);
          else nextMissing.push(lists[i]);
        });

        stillMissing = nextMissing;
        if (stillMissing.length > 0) {
          requestLogger.info(
            `${stillMissing.length} occupancy shape(s) still had no hotels within ${radius}${config.hotelSearch.unit} of ${airport.iataCode}, widening search for just those`,
            { context: this.context, stillMissingCount: stillMissing.length },
          );
        }
      }

      const mergedRawHotels = Array.from(mergedByHid.values());
      requestLogger.info(
        `Successfully received ${mergedRawHotels.length} merged hotels from RateHawk API`,
        { context: this.context },
      );
      if (options?.stats) {
        options.stats.supplierHotels += mergedRawHotels.length;
        options.stats.withTaxAtHotel += mergedRawHotels.filter((hotel) =>
          this.chargesAtProperty(hotel),
        ).length;
      }
      if (mergedRawHotels.length === 0) {
        throw new NotFoundException(
          `No hotels found near airport ${airport.iataCode} for the requested occupancies`,
        );
      }

      return this.normalizeAvailabilityHotels(
        mergedRawHotels,
        checkInDate,
        checkOutDate,
        options?.includePayAtHotel,
      );
    } catch (error: any) {
      requestLogger.error(`Error querying RateHawk API: ${error.message}`, {
        context: this.context,
        stack: error.stack,
      });
      if (
        error instanceof NotFoundException ||
        error instanceof ServiceUnavailableException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new ServiceUnavailableException(error.message);
    }
  }

  /** Reads `ratehawk-cache/<runId>/<guestListKey>.json` (newest run first). */
  private async loadCachedOccupancyResponse(
    rooms: RoomOccupancy[],
    requestLogger: Logger,
  ): Promise<any[]> {
    const fileName = `${this.guestListKey(rooms)}.json`;
    let runDirNames: string[];
    try {
      runDirNames = await fs.readdir(this.occupancyCacheDir);
    } catch {
      requestLogger.warn("RateHawk cache directory not found", {
        context: this.context,
        cacheDir: this.occupancyCacheDir,
      });
      return [];
    }
    const runDirs = (
      await Promise.all(
        runDirNames.map(async (name) => {
          const dirPath = path.join(this.occupancyCacheDir, name);
          try {
            const stats = await fs.stat(dirPath);
            return stats.isDirectory()
              ? { dirPath, mtimeMs: stats.mtimeMs }
              : null;
          } catch {
            return null;
          }
        }),
      )
    )
      .filter((entry): entry is { dirPath: string; mtimeMs: number } => !!entry)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const { dirPath } of runDirs) {
      try {
        const raw = JSON.parse(
          await fs.readFile(path.join(dirPath, fileName), "utf-8"),
        );
        return raw?.hotels ?? [];
      } catch {
        continue;
      }
    }
    requestLogger.warn("No cached RateHawk response found for occupancy", {
      context: this.context,
      occupancyFile: fileName,
    });
    return [];
  }

  private async searchGuestListsFromJson(
    airport: { iataCode: string; latitude: number; longitude: number },
    checkInDate: string,
    checkOutDate: string,
    guestLists: RoomOccupancy[][],
    requestLogger: Logger,
  ): Promise<AvailabilityHotel[]> {
    requestLogger.info(
      "Loading hotel availability from cached RateHawk responses",
      {
        context: this.context,
        airportCode: airport.iataCode,
        occupancyCount: guestLists.length,
        cacheDir: this.occupancyCacheDir,
      },
    );

    const mergedByHid = new Map<number, any>();
    for (const rooms of guestLists) {
      const hotels = await this.loadCachedOccupancyResponse(
        rooms,
        requestLogger,
      );
      for (const hotel of this.tagRates(hotels, rooms)) {
        const hid = Number(hotel?.hid);
        if (!hid) continue;
        const existing = mergedByHid.get(hid);
        if (!existing) mergedByHid.set(hid, hotel);
        else
          existing.rates = [...(existing.rates ?? []), ...(hotel.rates ?? [])];
      }
    }

    const mergedRawHotels = Array.from(mergedByHid.values());
    if (mergedRawHotels.length === 0) {
      throw new NotFoundException(
        `No cached hotel data found near airport ${airport.iataCode} for the requested occupancies`,
      );
    }
    return this.normalizeAvailabilityHotels(
      mergedRawHotels,
      checkInDate,
      checkOutDate,
    );
  }

  // ------------------------------------------------------------ content

  private static readonly POLICY_LABELS: Record<string, string> = {
    deposit: "Deposit",
    add_fee: "Additional fees",
    extra_bed: "Extra bed",
    cot: "Cot",
    children: "Children",
    children_meal: "Children's meals",
    meal: "Meals",
    pets: "Pets",
    parking: "Parking",
    internet: "Internet",
    shuttle: "Shuttle / transfer",
    check_in_check_out: "Early check-in / late check-out",
    no_show: "No-show",
    visa: "Visa support",
  };

  private parsePolicies(hotel: any): HotelPolicies | null {
    const struct = hotel?.metapolicy_struct;
    const items: HotelPolicies["items"] = [];
    if (struct && typeof struct === "object") {
      for (const [key, value] of Object.entries(struct)) {
        const entries = Array.isArray(value) ? value : [value];
        const details = entries
          .map((entry) => this.policyText(entry))
          .filter((text): text is string => !!text);
        if (details.length) {
          items.push({
            category: RatehawkProvider.POLICY_LABELS[key] ?? this.humanize(key),
            details,
          });
        }
      }
    }
    const extraInfo = this.plainText(hotel?.metapolicy_extra_info);
    const time = (value: unknown) =>
      typeof value === "string" && value ? value.slice(0, 5) : null;
    const policies: HotelPolicies = {
      checkInTime: time(hotel?.check_in_time),
      checkOutTime: time(hotel?.check_out_time),
      extraInfo,
      items,
      raw: struct ?? null,
    };
    return items.length || extraInfo || policies.checkInTime || policies.checkOutTime
      ? policies
      : null;
  }

  private policyText(entry: unknown): string | null {
    if (!entry || typeof entry !== "object") {
      return null;
    }
    const isEmpty = (value: unknown) =>
      value === null || value === undefined || value === "" || value === "unspecified";
    const record = entry as Record<string, unknown>;
    const parts: string[] = [];
    if (!isEmpty(record.price)) {
      const currency = record.currency ?? record.currency_code;
      const unit = isEmpty(record.price_unit)
        ? ""
        : ` ${String(record.price_unit).replace(/_/g, " ")}`;
      parts.push(`${currency ? `${currency} ` : ""}${record.price}${unit}`);
    }
    for (const [key, value] of Object.entries(record)) {
      if (
        ["price", "currency", "currency_code", "price_unit"].includes(key) ||
        isEmpty(value) ||
        typeof value === "object"
      ) {
        continue;
      }
      if (key === "inclusion") {
        parts.push(
          value === "included"
            ? "included in the price"
            : value === "not_included"
              ? "not included (payable at the property)"
              : this.humanize(String(value)),
        );
        continue;
      }
      parts.push(`${this.humanize(key)}: ${this.humanize(String(value))}`);
    }
    return parts.length ? parts.join("; ") : null;
  }

  private humanize(value: string): string {
    const text = value.replace(/_/g, " ").trim();
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  private plainText(value: unknown): string | null {
    if (typeof value !== "string") {
      return null;
    }
    const text = value
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|li|div|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return text || null;
  }

  async getOrderInfo(
    bookingReferences: string[],
    requestId: string,
  ): Promise<{ status: string | null; orders: unknown[] } | null> {
    if (!this.hasCredentials() || bookingReferences.length === 0) {
      return null;
    }
    const log = this.logFor(requestId);
    const data = await this.call<{ orders?: any[] }>(
      "hotel/order/info/",
      {
        ordering: { ordering_type: "desc", ordering_by: "created_at" },
        pagination: {
          page_size: String(Math.max(bookingReferences.length, 1)),
          page_number: "1",
        },
        search: { partner_order_ids: bookingReferences },
        language: LANGUAGE,
      },
      log,
    );
    const orders = Array.isArray(data?.orders) ? data.orders : [];
    const statuses = [
      ...new Set(
        orders
          .map((order: any) => order?.status)
          .filter((status: unknown): status is string => !!status),
      ),
    ];
    return { status: statuses.length ? statuses.join(",") : null, orders };
  }

  /** Maps one Content API hotel to the static data we store. */
  private toStaticContent(hotel: any): HotelStaticContent {
    // ETG addresses usually end with the city already; add it only when missing.
    const street = hotel.address ? String(hotel.address).trim() : "";
    const city = hotel.region?.name ? String(hotel.region.name).trim() : "";
    const address =
      city && !street.toLowerCase().includes(city.toLowerCase())
        ? [street, city].filter(Boolean).join(", ")
        : street;
    const imageTemplate: string | undefined =
      hotel.images_ext?.[0]?.url ?? hotel.images?.[0];
    const amenities: string[] = Array.isArray(hotel.amenity_groups)
      ? Array.from(
          new Set<string>(
            hotel.amenity_groups.flatMap((group: any) =>
              Array.isArray(group?.amenities) ? group.amenities.map(String) : [],
            ),
          ),
        ).slice(0, 15)
      : [];
    const stars = Number(hotel.star_rating);
    return {
      hotelCode: String(hotel.hid),
      name: hotel.name ? String(hotel.name) : null,
      starRating: Number.isFinite(stars) && stars > 0 ? stars : null,
      kind: hotel.kind ? String(hotel.kind) : null,
      address: address || null,
      postalCode: hotel.postal_code ? String(hotel.postal_code) : null,
      countryCode: hotel.region?.country_code
        ? String(hotel.region.country_code).toUpperCase()
        : null,
      isActive: !hotel.is_closed && !hotel.deleted,
      latitude: hotel.latitude ?? null,
      longitude: hotel.longitude ?? null,
      contact: {
        phones: hotel.phone
          ? [{ phoneNumber: String(hotel.phone), phoneType: "PHONEHOTEL" }]
          : [],
        email: hotel.email ? String(hotel.email) : null,
      },
      website: null,
      imageUrl: imageTemplate
        ? imageTemplate.replace("{size}", "1024x768")
        : null,
      amenities,
      policies: this.parsePolicies(hotel),
    };
  }

  /** Content API, at most 100 hotels per call (ETG limit). */
  async fetchHotelsStaticContent(
    hotelCodes: string[],
    requestId: string,
  ): Promise<HotelStaticContent[]> {
    const log = this.logFor(requestId);
    this.assertCredentials(log);
    const hids = [...new Set(hotelCodes.map(Number))].filter(
      (hid) => Number.isInteger(hid) && hid > 0,
    );
    const chunks: number[][] = [];
    for (let i = 0; i < hids.length; i += 100) {
      chunks.push(hids.slice(i, i + 100));
    }
    const results = await this.mapWithConcurrency(
      chunks,
      this.maxConcurrency,
      (chunk) => this.fetchHotelContentByIds(chunk, log),
    );
    return results
      .flat()
      .filter((hotel: any) => Number(hotel?.hid) > 0)
      .map((hotel: any) => this.toStaticContent(hotel));
  }

  // Profile of one hotel via the Content API (callers prefer our stored hotels table).
  async getHotelContentDetails(
    hotelCode: string,
    requestId: string,
    requestLogger: Logger,
  ): Promise<HotelContentDetails | null> {
    if (!config.hotelSearch.isAllowFetchHotelDetails) {
      return {
        address: "",
        contact: { phones: [], email: "" },
        latitude: null,
        longitude: null,
        distanceFromAirportKm: null,
        imageUrl: "",
        website: "",
        amenities: [],
      };
    }
    if (!this.hasCredentials()) {
      return null;
    }

    const hid = Number(hotelCode);
    if (!Number.isFinite(hid) || hid <= 0) {
      return null;
    }

    try {
      const hotels = await this.fetchHotelContentByIds([hid], requestLogger);
      const hotel = hotels.find((h: any) => Number(h?.hid) === hid) ?? hotels[0];
      if (!hotel) return null;
      const {
        hotelCode,
        kind,
        postalCode,
        countryCode,
        isActive,
        ...content
      } = this.toStaticContent(hotel);
      return { ...content, distanceFromAirportKm: null };
    } catch (error: any) {
      requestLogger.error(
        `Error querying RateHawk hotel content for hotel '${hotelCode}': ${error.message}`,
        { context: this.context, stack: error.stack },
      );
      return null;
    }
  }

  // ------------------------------------------------------ prebook / book

  /** Stable identity of a room across search and hotelpage (ETG rg_ext). */
  private roomGroupSignature(rgExt: unknown): string | null {
    if (!rgExt || typeof rgExt !== "object") {
      return null;
    }
    return JSON.stringify(
      Object.entries(rgExt as Record<string, unknown>).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    );
  }

  /** Shown net price of a raw ETG rate, from its chosen payment type. */
  private rawShownPrice(rate: any): number {
    return this.netAmounts(this.pickPaymentType(rate?.payment_options?.payment_types))
      .shown;
  }

  /** The rh2 key a raw hotelpage/prebook rate would get (for replacement records). */
  private keyForRawRate(key: RatehawkRateKey, rate: any): string {
    const payment = this.pickPaymentType(rate?.payment_options?.payment_types);
    return this.encodeRateKey({
      hid: key.hid,
      checkin: key.checkin,
      checkout: key.checkout,
      adults: key.adults,
      childrenAges: key.childrenAges,
      roomName: rate?.room_name ? String(rate.room_name) : null,
      meal: rate?.meal ? String(rate.meal) : null,
      roomGroup: this.roomGroupSignature(rate?.rg_ext),
      ...(key.rooms ? { rooms: key.rooms } : {}),
      netPrice: this.netAmounts(payment).shown,
      currency: payment
        ? String(payment.show_currency_code ?? payment.currency_code ?? config.currency)
        : null,
      paymentType: payment?.type ? String(payment.type) : null,
      freeCancellationBefore: payment?.cancellation_penalties?.free_cancellation_before
        ? String(payment.cancellation_penalties.free_cancellation_before)
        : null,
      matchHash: rate?.match_hash ? String(rate.match_hash) : null,
      bookHash: null,
    });
  }

  /**
   * rh2 keys: finds the planned offer itself on the hotelpage, by match_hash
   * when the search gave one, else by room group + meal + payment type +
   * cancellation + price. When it is gone, the cheapest rate of the same room
   * (room group, else room name, and meal) is a replacement, accepted only up
   * to RATE_REMATCH_MAX_INCREASE_PCT above the planned price. Hashes are only
   * used to re-find the offer, never stored as the booking credential.
   */
  private matchPlannedOffer(
    key: DecodedRateKey,
    rateKey: string,
    bookable: any[],
  ): { hpRate: any; matchedBy: string; replacement?: RateReplacement } {
    const plannedPrice = Number(key.netPrice);
    const sameMeal = (rate: any) =>
      (rate.meal ? String(rate.meal) : null) === (key.meal ?? null);
    const sameRoom = (rate: any) =>
      key.roomGroup
        ? this.roomGroupSignature(rate.rg_ext) === key.roomGroup
        : String(rate.room_name ?? "") === (key.roomName ?? "");
    const freeCancel = (rate: any) =>
      this.pickPaymentType(rate.payment_options?.payment_types)
        ?.cancellation_penalties?.free_cancellation_before ?? null;
    const paymentType = (rate: any) =>
      this.pickPaymentType(rate.payment_options?.payment_types)?.type ?? null;

    const byMatchHash = key.matchHash
      ? bookable.find((rate) => rate.match_hash === key.matchHash)
      : undefined;
    if (byMatchHash) return { hpRate: byMatchHash, matchedBy: "match_hash" };
    const exact = bookable.find(
      (rate) =>
        sameRoom(rate) &&
        sameMeal(rate) &&
        paymentType(rate) === (key.paymentType ?? null) &&
        (freeCancel(rate) ? String(freeCancel(rate)) : null) ===
          (key.freeCancellationBefore ?? null) &&
        Math.abs(this.rawShownPrice(rate) - plannedPrice) < 0.005,
    );
    if (exact) return { hpRate: exact, matchedBy: "offer_attributes" };

    // bookable is sorted cheapest first.
    const sameRoomRate = bookable.find((rate) => sameRoom(rate) && sameMeal(rate));
    const limit =
      plannedPrice * (1 + config.hotelBooking.rateRematchMaxIncreasePct / 100);
    if (!sameRoomRate) {
      throw new RateReplacementRejectedError(
        "The planned RateHawk offer is gone and the hotel has no other rate for that room and meal",
        {
          plannedRateKey: rateKey,
          plannedPrice,
          bookedRateKey: null,
          bookedPrice: null,
          currency: key.currency ?? null,
          matchedBy: "none",
          reason: "offer_gone",
        },
      );
    }
    const price = this.rawShownPrice(sameRoomRate);
    const replacement: RateReplacement = {
      plannedRateKey: rateKey,
      plannedPrice,
      bookedRateKey: this.keyForRawRate(key, sameRoomRate),
      bookedPrice: price,
      currency: key.currency ?? null,
      matchedBy: key.roomGroup ? "room_group_and_meal" : "room_name_and_meal",
      reason: "rematched_within_tolerance",
    };
    if (price > limit + 0.005) {
      throw new RateReplacementRejectedError(
        `The planned RateHawk offer is gone; the same room now costs ${price} (planned ${plannedPrice}, at most ${config.hotelBooking.rateRematchMaxIncreasePct}% more allowed)`,
        { ...replacement, bookedRateKey: null, reason: "above_tolerance" },
      );
    }
    return { hpRate: sameRoomRate, matchedBy: replacement.matchedBy, replacement };
  }

  /** Re-prices a search rate: hotelpage (by hotel id) -> the planned offer -> prebook. */
  private async prebookRate(
    rateKey: string,
    log: RhLogger,
    residency: string | null = null,
  ) {
    const key = this.decodeRateKey(rateKey);

    const hotelpage = await this.call<{ hotels?: any[] }>(
      "search/hp/",
      {
        checkin: key.checkin,
        checkout: key.checkout,
        language: LANGUAGE,
        guests: this.keyRooms(key).map((room) => ({
          adults: room.adults,
          children: room.childrenAges,
        })),
        ...(residency ? { residency } : {}),
        currency: config.currency,
        hid: key.hid,
      },
      log,
    );
    const hpHotel = hotelpage?.hotels?.[0];
    // TEMPORARILY DISABLED with the search filter above: hotels with taxes
    // payable at the property can be booked.
    // if (this.chargesAtProperty(hpHotel)) {
    //   throw new ConflictException(
    //     "The hotel charges taxes payable at the property; passengers must not pay the hotel",
    //   );
    // }
    const bookable = (hpHotel?.rates ?? [])
      .filter(
        (rate: any) =>
          !!rate?.book_hash &&
          this.pickPaymentType(rate.payment_options?.payment_types)?.type ===
            "deposit",
      )
      .sort(
        (a: any, b: any) =>
          this.netAmounts(this.pickPaymentType(a.payment_options?.payment_types))
            .shown -
          this.netAmounts(this.pickPaymentType(b.payment_options?.payment_types))
            .shown,
      );
    let hpRate: any;
    let matchedBy: string;
    let replacement: RateReplacement | undefined;
    if (key.version === 2) {
      try {
        ({ hpRate, matchedBy, replacement } = this.matchPlannedOffer(
          key,
          rateKey,
          bookable,
        ));
      } catch (error) {
        if (error instanceof RateReplacementRejectedError) {
          log.warn("RateHawk planned offer could not be booked as planned", {
            context: this.context,
            hid: key.hid,
            ...error.replacement,
            bookableRates: bookable.length,
          });
        }
        throw error;
      }
    } else {
      // rh1 (room-only) keys: the matching used before rh2, unchanged.
      const sameMeal = (rate: any) =>
        (rate.meal ? String(rate.meal) : null) === (key.meal ?? null);
      const byRoomGroup = key.roomGroup
        ? bookable.find(
            (rate: any) =>
              this.roomGroupSignature(rate.rg_ext) === key.roomGroup &&
              sameMeal(rate),
          )
        : undefined;
      const byRoomName = byRoomGroup
        ? undefined
        : key.roomName
          ? bookable.find(
              (rate: any) =>
                String(rate.room_name ?? "") === key.roomName && sameMeal(rate),
            )
          : undefined;
      hpRate = byRoomGroup ?? byRoomName ?? bookable[0];
      matchedBy = byRoomGroup
        ? "room_group_and_meal"
        : byRoomName
          ? "room_name_and_meal"
          : hpRate
            ? "cheapest_deposit_rate"
            : "none";
    }
    log.info("Selected RateHawk hotelpage rate", {
      context: this.context,
      hid: key.hid,
      keyVersion: key.version,
      matchedBy,
      bookableRates: bookable.length,
      ...(replacement ? { replacement } : {}),
    });
    if (!hpRate?.book_hash) {
      throw new ConflictException(
        "The selected RateHawk rate is no longer available",
      );
    }

    const prebook = await this.call<{
      hotels?: any[];
      changes?: { price_changed?: boolean };
    }>("hotel/prebook/", { hash: hpRate.book_hash }, log);
    const rate = prebook?.hotels?.[0]?.rates?.[0];
    if (!rate?.book_hash) {
      throw new ConflictException("RateHawk prebook returned no bookable rate");
    }

    // Prebook can re-price too: the same limit applies to the final price.
    if (key.version === 2 && Number.isFinite(Number(key.netPrice))) {
      const plannedPrice = Number(key.netPrice);
      const finalPrice = this.rawShownPrice(rate);
      const limit =
        plannedPrice * (1 + config.hotelBooking.rateRematchMaxIncreasePct / 100);
      if (finalPrice > limit + 0.005) {
        const refused: RateReplacement = {
          plannedRateKey: rateKey,
          plannedPrice,
          bookedRateKey: null,
          bookedPrice: finalPrice,
          currency: key.currency ?? null,
          matchedBy: `${matchedBy}+prebook`,
          reason: "above_tolerance",
        };
        log.warn("RateHawk prebook price is above the allowed increase", {
          context: this.context,
          hid: key.hid,
          ...refused,
        });
        throw new RateReplacementRejectedError(
          `RateHawk prebook re-priced the offer to ${finalPrice} (planned ${plannedPrice}, at most ${config.hotelBooking.rateRematchMaxIncreasePct}% more allowed)`,
          refused,
        );
      }
      if (Math.abs(finalPrice - plannedPrice) >= 0.005) {
        replacement = {
          plannedRateKey: rateKey,
          plannedPrice,
          bookedRateKey: replacement?.bookedRateKey ?? this.keyForRawRate(key, rate),
          bookedPrice: finalPrice,
          currency: key.currency ?? null,
          matchedBy: replacement ? replacement.matchedBy : `${matchedBy}+prebook`,
          reason: "rematched_within_tolerance",
        };
      }
    }

    return {
      key,
      rate,
      bookHash: String(rate.book_hash),
      hotelSlug: hpHotel?.id,
      priceChanged: !!prebook.changes?.price_changed,
      payment: this.pickPaymentType(rate.payment_options?.payment_types),
      replacement,
    };
  }

  // HotelProvider.checkRate — hotelpage + prebook, then the hotel's real name/address.
  async checkRate(
    rateKey: string,
    requestId: string,
    options?: SupplierSearchOptions,
  ): Promise<HotelRateCheck> {
    const log = this.logFor(requestId);
    this.assertCredentials(log);
    this.assertBookingConfirmationEmail();

    try {
      this.logger.info(
        "Validating rate with RateHawk hotelpage + prebook",
        this.context,
        requestId,
      );
      const { key, rate, priceChanged, payment, bookHash, hotelSlug, replacement } =
        await this.prebookRate(rateKey, log, this.residencyFor(options));

      this.logger.info(
        "Successfully validated rate with RateHawk",
        this.context,
        requestId,
      );

      return {
        hotelCode: String(key.hid),
        hotelName: this.nameFromSlug(hotelSlug, key.hid),
        category: "",
        address: null,
        checkInDate: key.checkin,
        checkOutDate: key.checkout,
        roomName: String(rate.room_name ?? ""),
        boardName: this.mealName(rate.meal),
        adults: key.adults,
        children: key.childrenAges.length,
        netPrice: this.netAmounts(payment).shown,
        buyingPrice: this.netAmounts(payment).charged,
        currency: String(
          payment?.show_currency_code ?? payment?.currency_code ?? config.currency,
        ),
        cancellationPolicies: (payment?.cancellation_penalties?.policies ?? [])
          .filter((p: any) => Number(p.amount_show ?? p.amount_charge ?? 0) > 0)
          .map((p: any) => ({
            amount: Number(p.amount_show ?? p.amount_charge),
            from: String(p.start_at ?? new Date().toISOString()),
          })),
        rateComments: this.taxComments(payment),
        taxesAtProperty: this.taxesAtProperty(payment),
        priceChanged,
        bookingKey: this.encodePrebookedKey({ key, bookHash, payment }),
        ...(replacement ? { replacement } : {}),
        ...(key.rooms && key.rooms.length > 1
          ? {
              rooms: key.rooms.map((room) => ({
                adults: room.adults,
                children: room.childrenAges.length,
              })),
            }
          : {}),
      };
    } catch (error: any) {
      this.logger.error(
        `Error calling RateHawk CheckRate: ${error.message}`,
        this.context,
        requestId,
        { stack: error.stack },
      );
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException ||
        error instanceof RateReplacementRejectedError
      ) {
        throw error;
      }
      throw new ServiceUnavailableException(
        `RateHawk CheckRate failed: ${error.message}`,
      );
    }
  }

  /** ETG allows only letters, spaces and -,.' in guest names (max 50). */
  private sanitizeName(value: string | undefined, fallback: string): string {
    const cleaned = String(value ?? "")
      .replace(/[^\p{L}\s\-,.'’]/gu, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 50);
    return cleaned || fallback;
  }

  /**
   * prebook -> booking/form -> booking/finish -> poll booking/finish/status.
   * `bookingReference` is our partner_order_id (what cancel takes); ETG's own
   * order number is returned as `supplierOrderId`. Paid from the B2B deposit,
   * so `paymentData` is not used.
   */
  async bookHotel(
    bookingData: RatehawkBookingRequest,
    rateKey: string,
    paymentData: any,
    requestId: string,
  ): Promise<RatehawkBookingResult> {
    const log = this.logFor(requestId);
    this.assertCredentials(log);
    this.assertBookingConfirmationEmail();
    const userEmail = this.bookingConfirmationEmail || bookingData.contactEmail;
    if (!this.bookingConfirmationEmail) {
      log.warn(
        "BOOKING_CONFIRMATION_EMAIL not set; sandbox booking uses the airline email",
        { context: this.context, bookingId: bookingData.bookingId },
      );
    }
    if (!userEmail || !bookingData.contactPhone) {
      throw new BadRequestException(
        "RateHawk bookings require a contact email and phone",
      );
    }

    // Once finish has been sent, ETG may complete the order even if we never
    // see the result; only a final ETG error proves nothing was booked.
    let partnerOrderId = "";
    let finishAttempted = false;

    try {
      const checked = rateKey.startsWith(PREBOOKED_KEY_PREFIX)
        ? this.decodePrebookedKey(rateKey)
        : await this.prebookRate(rateKey, log);
      const { key } = checked;

      this.logger.info(
        "Creating live reservation with RateHawk",
        this.context,
        requestId,
        {
          bookingId: bookingData.bookingId,
          priceChanged: checked.priceChanged,
        },
      );

      // ETG: on timeout/unknown/5xx retry the form with a NEW partner_order_id.
      let form: any = null;
      for (
        let attempt = 1;
        attempt <= this.maxAttempts && !form;
        attempt += 1
      ) {
        partnerOrderId = crypto.randomUUID();
        try {
          form = await this.call<any>(
            "hotel/order/booking/form/",
            {
              partner_order_id: partnerOrderId,
              book_hash: checked.bookHash,
              language: LANGUAGE,
              // ETG only uses the end-user IP for card payments; we pay by deposit.
              user_ip: bookingData.userIp || "127.0.0.1",
            },
            log,
            { retry: false, timeoutMs: this.bookingFormTimeoutMs },
          );
        } catch (error: any) {
          if (!this.isTransient(error) || attempt === this.maxAttempts) {
            throw error;
          }
          await this.sleep(this.backoffMs(attempt));
        }
      }

      const payment = this.pickPaymentType(form?.payment_types);
      if (!payment) {
        throw new Error("RateHawk booking form returned no payment types");
      }
      if (payment.type !== "deposit" || payment.is_need_credit_card_data) {
        throw new Error(
          `RateHawk rate requires payment type '${payment.type}' with card data, which is not supported`,
        );
      }

      await bookingData.onSupplierOrderCreated?.(partnerOrderId);

      // ETG wants one guest entry per person, rooms in the hotelpage order;
      // only the lead passenger is named.
      const firstName = this.sanitizeName(bookingData.firstName, "Guest");
      const lastName = this.sanitizeName(bookingData.lastName, "Guest");
      const rooms = this.keyRooms(key).map((room) => ({
        guests: [
          { first_name: firstName, last_name: lastName },
          ...Array.from({ length: Math.max(0, room.adults - 1) }, () => ({
            first_name: "Guest",
            last_name: lastName,
          })),
          ...room.childrenAges.map((age) => ({
            first_name: "Guest",
            last_name: lastName,
            is_child: true,
            age,
          })),
        ],
      }));

      const sendFinish = () =>
        this.call(
          "hotel/order/booking/finish/",
          {
            user: {
              email: userEmail,
              phone: bookingData.contactPhone,
            },
            partner: {
              partner_order_id: partnerOrderId,
              comment: `PNR ${bookingData.pnr} / booking ${bookingData.bookingId}`,
            },
            language: LANGUAGE,
            rooms,
            payment_type: {
              type: payment.type,
              amount: String(payment.amount),
              currency_code: String(payment.currency_code),
            },
          },
          log,
          { retry: false, timeoutMs: this.bookingFinishTimeoutMs },
        );

      // ETG: timeout/unknown/5xx from finish means "go poll the status", not failure.
      let finishWasTransient = false;
      finishAttempted = true;
      try {
        await sendFinish();
      } catch (error: any) {
        if (!this.isTransient(error)) throw error;
        finishWasTransient = true;
      }

      if (bookingData.awaitBookingWebhook) {
        // Webhook mode: the result comes from ETG's webhook, not status polls.
        const outcome = await bookingData.awaitBookingWebhook(partnerOrderId);
        if (outcome === "failed") {
          throw new RatehawkApiError(
            "booking webhook",
            200,
            "failed",
            "ETG reported the booking as failed",
          );
        }
        if (outcome === null) {
          throw new Error(
            `no booking webhook within ${this.bookingStatusTimeoutMs / 1000}s`,
          );
        }
      } else {
        try {
          await this.waitForBookingCompletion(partnerOrderId, requestId, log);
        } catch (error: any) {
          // The dropped finish never reached ETG: send it once more for the same order.
          if (
            !finishWasTransient ||
            !(error instanceof RatehawkApiError) ||
            error.code !== "booking_finish_did_not_succeed"
          ) {
            throw error;
          }
          log.warn("RateHawk finish did not register; resending once", {
            partnerOrderId,
          });
          try {
            await sendFinish();
          } catch (retryError: any) {
            if (!this.isTransient(retryError)) throw retryError;
          }
          await this.waitForBookingCompletion(partnerOrderId, requestId, log);
        }
      }

      // finish is paid with the form's `amount`; we record the show net as the
      // price and the charge net as our cost. booking/form carries no
      // commission_info, so read them from the prebook rate.
      const { shown, charged } = this.netAmounts(checked.payment ?? payment);

      this.logger.info(
        "Successfully created booking with RateHawk",
        this.context,
        requestId,
        { partnerOrderId, orderId: form?.order_id },
      );

      return {
        bookingReference: partnerOrderId,
        supplierOrderId: String(form?.order_id ?? ""),
        status: HotelAllocationStatus.CONFIRMED,
        hotelName: "",
        hotelAddress: "",
        checkInDate: key.checkin,
        checkOutDate: key.checkout,
        totalRooms: rooms.length,
        costPerRoom: shown / rooms.length,
        price: shown,
        buyingPrice: charged,
      };
    } catch (error: any) {
      this.logger.error(
        `Error calling RateHawk Bookings API: ${error.message}`,
        this.context,
        requestId,
        { stack: error.stack, partnerOrderId },
      );
      const provenNotBooked =
        (error instanceof RatehawkApiError && !this.isTransient(error)) ||
        /3-D Secure/.test(String(error?.message));
      if (finishAttempted && !provenNotBooked) {
        throw new HotelBookingOutcomeUnknownError(
          `RateHawk booking ${partnerOrderId} outcome unknown: ${error.message}`,
          partnerOrderId,
        );
      }
      if (
        error instanceof RatehawkApiError &&
        error.code === "unauthorized_group_booking"
      ) {
        throw new HotelGroupBookingRestrictedError(
          `RateHawk refused the booking as a group booking: ${error.message}`,
        );
      }
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException ||
        error instanceof RateReplacementRejectedError
      ) {
        throw error;
      }
      throw new ServiceUnavailableException(
        `RateHawk Bookings API failed: ${error.message}`,
      );
    }
  }

  /** One booking/finish/status check, used to confirm a webhook's reported status. */
  async checkBookingStatus(
    partnerOrderId: string,
    requestId: string,
  ): Promise<{ state: "booked" | "failed" | "processing"; code: string | null }> {
    const log = this.logFor(requestId);
    this.assertCredentials(log);
    const envelope = await this.request<any>(
      "hotel/order/booking/finish/status/",
      { partner_order_id: partnerOrderId },
      log,
      { retry: false },
    );
    if (envelope?.status === "ok") {
      return { state: "booked", code: null };
    }
    const code = envelope?.error ?? null;
    if (!!code && RatehawkProvider.BOOKING_FAILED_ERRORS.has(code)) {
      return { state: "failed", code };
    }
    // Still processing, or an error that does not settle the outcome.
    return { state: "processing", code };
  }

  /** Polls booking/finish/status until `ok`, a final error, or the booking timeout. */
  private async waitForBookingCompletion(
    partnerOrderId: string,
    requestId: string,
    log: RhLogger,
  ): Promise<void> {
    const deadline = Date.now() + this.bookingStatusTimeoutMs;
    for (;;) {
      let envelope: RatehawkEnvelope<any> | null = null;
      try {
        envelope = await this.request<any>(
          "hotel/order/booking/finish/status/",
          { partner_order_id: partnerOrderId },
          log,
          { retry: false },
        );
      } catch (error: any) {
        if (!this.isTransient(error)) throw error;
      }

      if (envelope?.status === "ok") return;
      const code = envelope?.error ?? null;
      const stillProcessing =
        !envelope ||
        envelope.status === "processing" ||
        (!!code && RatehawkProvider.RETRYABLE_ERRORS.has(code));
      if (!stillProcessing) {
        throw new RatehawkApiError(
          "hotel/order/booking/finish/status/",
          200,
          code,
          JSON.stringify(envelope),
        );
      }
      if (envelope?.data?.data_3ds) {
        throw new Error(
          "RateHawk booking requires 3-D Secure, which is not supported",
        );
      }
      if (Date.now() > deadline) {
        this.logger.warn(
          "RateHawk booking still processing after timeout; check the order before retrying",
          this.context,
          requestId,
          { partnerOrderId },
        );
        throw new Error(
          `RateHawk booking ${partnerOrderId} still processing after timeout`,
        );
      }
      await this.sleep(this.bookingStatusPollMs);
    }
  }

  // RateHawk-only: cancel by our partner_order_id (the bookingReference from bookHotel).
  async cancelBooking(
    partnerOrderId: string,
    requestId: string,
  ): Promise<{
    amountPayable: number;
    amountRefunded: number;
    currency: string;
  }> {
    const log = this.logFor(requestId);
    this.assertCredentials(log);
    try {
      // A just-completed order can take a few seconds to become visible to cancel.
      let data: any;
      for (let attempt = 1; ; attempt += 1) {
        try {
          data = await this.call<any>(
            "hotel/order/cancel/",
            { partner_order_id: partnerOrderId },
            log,
            { retry: false },
          );
          break;
        } catch (error: any) {
          const notYetVisible =
            error instanceof RatehawkApiError &&
            error.code === "order_not_found";
          if (!notYetVisible || attempt >= this.maxAttempts) throw error;
          await this.sleep(3000 * attempt);
        }
      }
      this.logger.info("Cancelled RateHawk booking", this.context, requestId, {
        partnerOrderId,
      });
      return {
        amountPayable: Number(data?.amount_payable?.amount ?? 0),
        amountRefunded: Number(data?.amount_refunded?.amount ?? 0),
        currency: String(
          data?.amount_refunded?.currency_code ??
            data?.amount_payable?.currency_code ??
            "",
        ),
      };
    } catch (error: any) {
      this.logger.error(
        `Error cancelling RateHawk booking: ${error.message}`,
        this.context,
        requestId,
        { stack: error.stack },
      );
      throw new ServiceUnavailableException(
        `RateHawk cancellation failed: ${error.message}`,
      );
    }
  }
}
