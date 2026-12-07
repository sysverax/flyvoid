import { apiClient, extractErrorMessage } from "@/src/lib/api-client";

export interface ListCancelledFlightsItemDTO {
  id: number;
  flightNumber: string;
  departureAirport: {
    id: number;
    code: string;
    name: string;
  };
  arrivalAirport: {
    id: number;
    code: string;
    name: string;
  };
  cancellationDate: string;
  totalBookings: number;
  totalPassengers: number;
  totalCost: number;
  status: string;
}

export interface ListCancelledFlightsResponseDataDto {
  cancelledFlights: ListCancelledFlightsItemDTO[];
  pagination: {
    page: number;
    limit: number;
    totalCount: number;
  };
}

export type CancelledFlightApiStatus =
  | "draft"
  | "in_progress"
  | "passengers_booking_confirmed"
  | "hotel_allocation_in_progress"
  | "allocated"
  | "paid"
  | "published";
export interface CreateCancelledFlightPayload {
  flightNumber: string;
  departureAirportId: number;
  arrivalAirportId: number;
  cancellationDate: string;
  checkInDate: string;
  checkOutDate: string;
  cancellationReason?: string;
  cancellationReasonText?: string;
  airlineId?: number;
}

export interface UpdateCancelledFlightPayload {
  flightNumber?: string;
  departureAirportId?: number;
  arrivalAirportId?: number;
  cancellationDate?: string;
  checkInDate?: string;
  checkOutDate?: string;
  cancellationReason?: string | null;
  cancellationReasonText?: string | null;
}

export interface BookingDTO {
  id: number | string;
  cancelledFlightId?: number;
  pnr: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  /** Passport country, ISO 3166-1 alpha-2 (e.g. "US"). */
  residency: string;
  travelClass: string;
  adults: number;
  children: number;
  /** One age per child (0-12). */
  childAges?: number[];
  /** Special Notes as entered: presets and free text, comma-separated. */
  specialNotes?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateBookingPayload {
  pnr: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  residency: string;
  travelClass: string;
  adults: number;
  children: number;
  childAges: number[];
  specialNotes?: string | null;
}

export type BookingField =
  | "pnr"
  | "firstName"
  | "lastName"
  | "email"
  | "phone"
  | "residency"
  | "travelClass"
  | "adults"
  | "children"
  | "childAges"
  | "specialNotes";

/** A CSV row that failed validation, kept until it is fixed or deleted. */
export interface FailedBookingDTO {
  id: number;
  /** Row in the file (header = row 1). */
  rowNumber: number;
  fileName: string | null;
  /** Values as text: normalised where they parsed, otherwise as in the file. */
  values: {
    pnr: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    residency: string;
    travelClass: string;
    adults: string;
    children: string;
    childAges: string[];
    specialNotes: string;
  };
  errors: Array<{ field: BookingField | null; message: string }>;
  createdAt: string;
}

export interface ImportBookingResponse {
  bookings: BookingDTO[];
  failedBookings: FailedBookingDTO[];
  summary: {
    totalBookings: number;
    validBookings: number;
    /** Rows already on the flight with the same details (skipped). */
    skippedBookings?: number;
    errorBookings: number;
  };
}

export interface ReviewCancelledFlightData {
  flight: {
    id: number;
    flightNumber: string;
    airlineId: number;
    departureAirportId: number;
    arrivalAirportId: number;
    route: {
      departureAirport: {
        id: number;
        code: string;
        name: string;
      };
      arrivalAirport: {
        id: number;
        code: string;
        name: string;
      };
    };
    cancellationDate: string;
    checkInDate?: string;
    checkOutDate?: string;
    cancellationReason: string | null;
    cancellationReasonText?: string | null;
    status: string;
    createdAt?: string;
    updatedAt?: string | null;
  };
  summary: {
    totalBookings: number;
    totalAdults: number;
    totalChildren: number;
  };
}

export type ReviewFlightResponse = ReviewCancelledFlightData;

export type HotelBookingStatus =
  | "draft"
  | "in_progress"
  | "confirmed"
  | "failed"
  | "manual_check"
  | "cancelled"
  | "completed";

export type PnrBookingStatus =
  | "SUCCESS"
  | "PENDING"
  | "FAILED"
  | "MANUAL_CHECK"
  | "NOT_STARTED";

export interface HotelAllocationHotel {
  hotelCode: string;
  hotelName: string;
  category: string;
  address: string | null;
  checkInDate: string | null;
  checkOutDate: string | null;
  totalRooms: number;
  totalPrice: number;
  rooms: Array<{
    adults: number;
    children: number;
    roomName: string;
    boardName: string;
    price: number;
  }>;
}

export interface HotelAllocationBookingResult {
  bookingId: number;
  pnr: string;
  travelClass: string;
  processingOrder: number | null;
  bookingStatus: PnrBookingStatus;
  hotel: HotelAllocationHotel | null;
  providerBookingReference: string | null;
  attempts: number;
  reason: string | null;
  /** FAILED PNRs only: why automatic booking failed. */
  reasonCode: PnrFailureCode | null;
  adults: number;
  children: number;
}

export type PnrFailureCode =
  | "NO_ROOM_SPLIT"
  | "INVALID_PASSENGERS"
  | "NO_AVAILABILITY"
  | "BOOKING_REJECTED"
  | "OTHER";

export interface HotelAllocationsResponse {
  cancelledFlightId: number;
  status: string;
  running: boolean;
  lastRunError: string | null;
  totalPnrs: number;
  successfulPnrs: number;
  pendingPnrs: number;
  failedPnrs: number;
  manualCheckPnrs: number;
  notStartedPnrs: number;
  fullyBooked: boolean;
  canRetry: boolean;
  awaitingSupplierCheck: boolean;
  nextSupplierCheckAt: string | null;
  results: HotelAllocationBookingResult[];
  totalPrice: number;
  totalRooms: number;
  totalActualPrice: number;
  totalSellingPrice: number;
  totalDiscounts: number;
  totalHotelTaxes: number;
  totalPlatformFee: number;
  currency: string;
}

export interface HotelAllocationProgressResponse {
  cancelledFlightId: number;
  status: string;
  running: boolean;
  lastRunError: string | null;
  totalPnrs: number;
  processedPnrs: number;
  successfulPnrs: number;
  pendingPnrs: number;
  failedPnrs: number;
  manualCheckPnrs: number;
  notStartedPnrs: number;
  fullyBooked: boolean;
}

export interface RoomOccupancy {
  adults: number;
  children: number;
}

export interface HotelOptionRoom extends RoomOccupancy {
  rateKey: string;
  roomName: string;
  boardName: string;
  price: number;
  currency: string;
  /** Free cancellation until this time; null when non-refundable or unknown. */
  freeCancellationUntil?: string | null;
  /** First penalty after the deadline. */
  cancellationPenalty?: number | null;
  /** Taxes the guest pays at the hotel (not in the price). */
  taxesAtProperty?: Array<{ name: string; amount: number; currencyCode: string | null }>;
}

/** GET /cancelled-flights/:id/hotels/:hotelCode: a hotel's stored profile. */
export interface HotelDetails {
  hotelCode: string;
  name: string | null;
  starRating: number | null;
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
  policies: {
    checkInTime: string | null;
    checkOutTime: string | null;
    extraInfo: string | null;
    items: Array<{ category: string; details: string[] }>;
  } | null;
}

export interface HotelRecommendation {
  hotelCode: string;
  hotelName: string;
  stars: number;
  meetsMinimum: boolean;
  address: string | null;
  imageUrl?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** Straight-line km from the departure airport. */
  distanceKm?: number | null;
  /** Free cancellation for the whole PNR until this time (earliest room deadline). */
  freeCancellationUntil?: string | null;
  mealPlans?: string[];
  totalPrice: number;
  currency: string;
  rooms: HotelOptionRoom[];
}

export interface HotelRecommendationsResponse {
  bookingId: number;
  pnr: string;
  travelClass: string;
  adults: number;
  children: number;
  /** Stay dates (YYYY-MM-DD at the hotel). */
  checkInDate: string;
  checkOutDate: string;
  radius: number;
  radiusUnit: string;
  /** Radius automatic booking starts from. */
  defaultRadius: number;
  minStars: number;
  maxRadius: number;
  roomLimits: { maxRooms: number; maxAdultsPerRoom: number; maxChildrenPerRoom: number };
  /** False when no arrangement can place this party with an adult in every room. */
  arrangementPossible: boolean;
  /** Why there is no recommended split; null when there is one. */
  splitError: string | null;
  /** Rooms searched; null when nothing was searched (no split and no custom rooms). */
  rooms: RoomOccupancy[] | null;
  splitOptions: Array<{ rooms: RoomOccupancy[]; recommended: boolean }>;
  options: HotelRecommendation[];
}

/** An API error with its HTTP status (undefined for network errors). */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export interface HotelSummaryCancelledFlightSummaryDto {
  totalBookings: number;
  totalAdults: number;
  totalChildren: number;
  totalRooms: number;
  totalHotelCost: number;
  totalDiscount: number;
  totalHotelTax: number;
  totalPlatformFee: number;
  totalPayable: number;
}

export interface HotelSummaryResponse {
  summary: HotelSummaryCancelledFlightSummaryDto;
}

export interface HotelBookingPassengerDto {
  id: number;
  cancelledFlightId: number;
  pnr: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  travelClass: string;
  adults: number;
  children: number;
}

export interface HotelBookingItemDTO {
  id: number;
  passengerBooking: HotelBookingPassengerDto;
  cancelledFlightId: number;
  hotelName: string;
  rating: string;
  totalRooms: number;
  totalCost: number | string;
  status?: HotelBookingStatus;
  bookingReference?: string | null;
  reason?: string | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface CancelledFlightHotelBookingListResponseDto {
  hotelBookings: HotelBookingItemDTO[];
  totalHotelBookings: number;
  currentPage: number;
  limit: number;
}

export interface HotelBookingRoomDetailDto {
  adults: number;
  children: number;
  roomName: string;
  boardName: string;
  price: number;
  taxesAtProperty?: Array<{
    name: string;
    amount: number;
    currencyCode: string | null;
  }>;
}

export interface HotelBookingHotelDetailDto {
  hotelCode: string;
  hotelName: string;
  category: string;
  address?: string | null;
  contact?: {
    phones: Array<{ phoneNumber: string; phoneType: string }>;
    email: string | null;
  } | null;
  latitude?: number | null;
  longitude?: number | null;
  distanceFromAirportKm?: number | null;
  imageUrl?: string | null;
  website?: string | null;
  checkInDate: string;
  checkOutDate: string;
  rooms: HotelBookingRoomDetailDto[];
  totalRooms: number;
  actualPrice: number;
  buyingPrice?: number;
  sellingPrice: number;
  tax: number;
  platformFee: number;
  discount: number;
  totalPrice: number;
  earnings?: number;
  status: string;
  bookingReference: string;
  createdAt: string;
  updatedAt: string | null;
  amenities?: string[];
  hotelPolicies?: HotelPoliciesDto | null;
}

export interface HotelPoliciesDto {
  checkInTime: string | null;
  checkOutTime: string | null;
  extraInfo: string | null;
  items: Array<{ category: string; details: string[] }>;
}

export interface HotelBookingDetailFlightDto {
  id: number;
  flightNumber: string;
  airlineId: number;
  departureAirportId: number;
  arrivalAirportId: number;
  cancellationDate: string;
  cancellationReason: string | null;
  status: string;
  createdAt: string;
  updatedAt: string | null;
  route: {
    departureAirport: {
      id: number;
      code: string;
      name: string;
    };
    arrivalAirport: {
      id: number;
      code: string;
      name: string;
    };
  };
}

export interface HotelBookingDetailDataDto {
  id: number;
  flight: HotelBookingDetailFlightDto;
  booking: BookingDTO;
  hotel: HotelBookingHotelDetailDto;
}

export interface HotelBookingDetailResponseDto {
  success: boolean;
  data: HotelBookingDetailDataDto;
  message?: string;
}

export const cancellationService = {
  async listCancelledFlights(params?: {
    page?: number;
    limit?: number;
    status?: CancelledFlightApiStatus;
    search?: string;
    airlineId?: number;
    startDate?: string;
    endDate?: string;
  }) {
    try {
      const response = await apiClient.get(`/cancelled-flights`, {
        params: {
          page: params?.page || 1,
          limit: params?.limit || 10,
          status: params?.status,
          search: params?.search,
          airlineId: params?.airlineId,
          startDate: params?.startDate,
          endDate: params?.endDate,
        },
      });
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to fetch bookings"));
    }
  },

  async reviewFlight(flightId: number | string) {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/review`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to fetch flight review details"),
      );
    }
  },

  async createCancelledFlight(payload: CreateCancelledFlightPayload) {
    try {
      const { airlineId, ...requestBody } = payload;
      const response = await apiClient.post("/cancelled-flights", requestBody);
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to create cancelled flight"),
      );
    }
  },

  async updateCancelledFlight(
    flightId: number | string,
    payload: UpdateCancelledFlightPayload,
  ) {
    try {
      const response = await apiClient.patch(
        `/cancelled-flights/${flightId}`,
        payload,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to update cancelled flight"),
      );
    }
  },

  async addBooking(flightId: number | string, payload: CreateBookingPayload) {
    try {
      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/bookings`,
        payload,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to add booking"));
    }
  },

  async listBookings(
    flightId: number | string,
    params?: { page?: number; limit?: number },
  ) {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/bookings`,
        {
          params: {
            page: params?.page || 1,
            limit: params?.limit || 50,
          },
        },
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to fetch bookings"));
    }
  },

  async importBookings(
    flightId: number | string,
    file: File,
  ): Promise<{
    success: boolean;
    message?: string;
    data: ImportBookingResponse;
  }> {
    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/bookings/import`,
        formData,
        {
          headers: {
            "Content-Type": "multipart/form-data",
          },
        },
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to import bookings"));
    }
  },

  async updateBooking(
    flightId: number | string,
    bookingId: number | string,
    payload: Partial<CreateBookingPayload>,
  ) {
    try {
      const response = await apiClient.patch(
        `/cancelled-flights/${flightId}/bookings/${bookingId}`,
        payload,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to update booking"));
    }
  },

  async deleteBooking(flightId: number | string, bookingId: number | string) {
    try {
      const response = await apiClient.delete(
        `/cancelled-flights/${flightId}/bookings/${bookingId}`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to delete booking"));
    }
  },

  async listFailedBookings(
    flightId: number | string,
  ): Promise<FailedBookingDTO[]> {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/booking-import-failures`,
      );
      return response.data?.data?.failedBookings ?? [];
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to fetch failed bookings"),
      );
    }
  },

  /** Saves a fixed failed row as a booking and removes the failed row. */
  async resolveFailedBooking(
    flightId: number | string,
    failureId: number | string,
    payload: CreateBookingPayload,
  ) {
    try {
      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/booking-import-failures/${failureId}/resolve`,
        payload,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to save booking"));
    }
  },

  async deleteFailedBooking(
    flightId: number | string,
    failureId: number | string,
  ) {
    try {
      const response = await apiClient.delete(
        `/cancelled-flights/${flightId}/booking-import-failures/${failureId}`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to delete failed booking"),
      );
    }
  },

  async deleteAllFailedBookings(flightId: number | string) {
    try {
      const response = await apiClient.delete(
        `/cancelled-flights/${flightId}/booking-import-failures`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to delete failed bookings"),
      );
    }
  },

  async confirmBookings(flightId: number | string) {
    try {
      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/bookings/confirm`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to confirm bookings"));
    }
  },

  async allocateHotels(flightId: number | string) {
    try {
      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/hotel-allocations`,
      );
      return response.data;
    } catch (error: any) {
      const wrapped = new Error(
        extractErrorMessage(error, "Failed to allocate hotels"),
      ) as Error & { status?: number };
      wrapped.status = error?.response?.status;
      throw wrapped;
    }
  },

  async getHotelAllocationStatus(flightId: number | string) {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/hotel-allocations`,
      );
      return response.data;
    } catch (error: unknown) {
      throw new Error(
        extractErrorMessage(error, "Failed to load hotel allocation status"),
      );
    }
  },

  async getHotelAllocationProgress(flightId: number | string) {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/hotel-allocations/progress`,
      );
      return response.data;
    } catch (error: unknown) {
      throw new Error(
        extractErrorMessage(error, "Failed to load hotel allocation progress"),
      );
    }
  },

  async getHotelRecommendations(
    flightId: number | string,
    bookingId: number | string,
    params?: { radius?: number; rooms?: RoomOccupancy[] },
  ): Promise<{ success: boolean; data: HotelRecommendationsResponse }> {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/bookings/${bookingId}/hotel-recommendations`,
        {
          params: {
            radius: params?.radius,
            rooms: params?.rooms
              ?.map((room) => `${room.adults}-${room.children}`)
              .join(","),
          },
        },
      );
      return response.data;
    } catch (error: unknown) {
      throw new ApiRequestError(
        extractErrorMessage(error, "Failed to load hotel recommendations"),
        (error as { response?: { status?: number } })?.response?.status,
      );
    }
  },

  async getHotelDetails(
    flightId: number | string,
    hotelCode: string,
  ): Promise<HotelDetails> {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/hotels/${encodeURIComponent(hotelCode)}`,
      );
      return response.data.data;
    } catch (error: unknown) {
      throw new Error(
        extractErrorMessage(error, "Failed to load hotel details"),
      );
    }
  },

  async bookRecommendedHotel(
    flightId: number | string,
    bookingId: number | string,
    option: HotelRecommendation,
  ) {
    try {
      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/bookings/${bookingId}/book-hotel`,
        {
          rateKeys: option.rooms.map((room) => room.rateKey),
          rooms: option.rooms.map(({ adults, children }) => ({
            adults,
            children,
          })),
        },
      );
      return response.data;
    } catch (error: unknown) {
      throw new Error(
        extractErrorMessage(error, "Failed to book the selected hotel"),
      );
    }
  },

  async getHotelSummary(flightId: number | string): Promise<{
    success: boolean;
    data: HotelSummaryResponse;
    message?: string;
  }> {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/hotel-summary`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to fetch hotel summary"),
      );
    }
  },

  async listHotelBookings(
    flightId: number | string,
    params?: { page?: number; limit?: number },
  ): Promise<{
    success: boolean;
    data: CancelledFlightHotelBookingListResponseDto;
    message?: string;
  }> {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/hotel-bookings`,
        {
          params: {
            page: params?.page || 1,
            limit: params?.limit || 10,
          },
        },
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to fetch hotel bookings"),
      );
    }
  },

  async getHotelBookingDetail(
    flightId: number | string,
    hotelBookingId: number | string,
  ): Promise<HotelBookingDetailResponseDto> {
    try {
      const response = await apiClient.get(
        `/cancelled-flights/${flightId}/hotel-bookings/${hotelBookingId}`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to fetch hotel booking details"),
      );
    }
  },

  async processPayment(flightId: number | string): Promise<{
    success: boolean;
    data?: any;
    message?: string;
  }> {
    try {
      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/payment`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(extractErrorMessage(error, "Failed to process payment"));
    }
  },

  async publishFlight(flightId: number | string): Promise<{
    success: boolean;
    data?: any;
    message?: string;
  }> {
    try {
      const response = await apiClient.post(
        `/cancelled-flights/${flightId}/publish`,
      );
      return response.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to publish cancelled flight"),
      );
    }
  },

  async exportFlightReport(flightId: number | string): Promise<void> {
    try {
      const res = await apiClient.get(`/cancelled-flights/${flightId}/report`, {
        responseType: "blob",
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", `invoice-${flightId}.pdf`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to export flight report."),
      );
    }
  },

  async getCancelledFlightsSummary(params?: {
    status?: string;
    search?: string;
    airlineId?: number;
    startDate?: string;
    endDate?: string;
  }): Promise<any> {
    try {
      // No timeFrame/timezone here; dashboard totals come from
      // dashboardService.getDashboardSummary.
      const response = await apiClient.get("/cancelled-flights/summary", {
        params,
      });
      return response.data.data;
    } catch (error: any) {
      throw new Error(
        extractErrorMessage(error, "Failed to fetch cancelled flights summary."),
      );
    }
  },
};
