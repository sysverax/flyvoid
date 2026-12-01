import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { Response } from "express";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
  ApiConflictResponse,
  ApiUnauthorizedResponse,
  ApiServiceUnavailableResponse,
  ApiExcludeEndpoint,
  ApiExtraModels,
  getSchemaPath,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RbacGuard } from "../auth/guards/rbac.guard";
import {
  RequireAccessControl,
  RequireUserRoles,
  RequireUserTypes,
} from "../auth/decorators/rbac.decorator";
import {
  AccessAction,
  AirlineAsset,
  PlatformAsset,
} from "../common/constants/access-control.constants";
import { UserType } from "../common/constants/user.constants";
import { BaseResponseDto } from "../common/dto/base-response.dto";
import { RequestId } from "../common/decorators/request-id.decorator";
import {
  REQUEST_ID_EXAMPLE,
  TIMESTAMP_EXAMPLE,
  createBadRequestErrorSchema,
  createConflictErrorSchema,
  createNotFoundErrorSchema,
  createUnauthorizedErrorSchema,
} from "../common/constants/swagger.constants";
import { CancelledFlightsService } from "./cancelled-flights.service";
import { FLIGHT_PAYMENT_STEP_ENABLED } from "./cancelled-flights.constants";
import { HotelAllocationService } from "./hotel-allocation.service";
import { config } from "../config/config";
import {
  CreateCancelledFlightDto,
  CancelledFlightResponseDto,
  UpdateCancelledFlightDto,
  CreateBookingDto,
  BookingResponseDto,
  CancelledFlightListResponseDto,
  CancelledFlightAdminListResponseDto,
  CancelledFlightShortListResponseDto,
  ImportBookingResponseDto,
  FailedBookingListResponseDto,
  UpdateBookingDto,
  ReviewCancelledFlightResponseDto,
  AllocateHotelDto,
  CheckRateRequestDto,
  BookHotelRequestDto,
  HotelAllocationsDto,
  HotelAllocationProgressDto,
  CancelledFlightHotelBookingListResponseDto,
  CancelledFlightBookingsListResponseDto,
  HotelSummaryCancelledFlightResponseDto,
} from "./dto";
import { HotelBookingDetailResponseDto } from "../hotel-bookings/dto";
import { PaginationQueryDto } from "../common/dto/pagination-query.dto";
import { AuthenticatedRequest } from "../auth/interfaces/authenticated-request.interface";
import { RequestLogger } from "../common/decorators/request-logger.decorator";
import { Logger } from "winston";
import { GetCancelledFlightsQueryDto } from "./dto/get-cancelled-flights-query.dto";
import { HotelRecommendationsQueryDto } from "./dto/hotel-recommendations-query.dto";
import {
  PlanPreviewHotelsRequestDto,
  SplitPreviewRequestDto,
} from "./dto/plan-preview-request.dto";
import { HotelSplitPreviewService } from "./hotel-split-preview.service";
import { GetCancelledFlightsSummaryQueryDto } from "./dto/get-cancelled-flights-summary-query.dto";
import { CancelledFlightsSummaryResponseDto } from "./dto/cancelled-flights-summary-response.dto";
import { RecommendationJobService } from "./recommendation-job.service";
import { RecommendationJobProcessor } from "./recommendation-job.processor";
import {
  StartRecommendationJobResponseDto,
  GetRecommendationJobResponseDto,
} from "./dto/recommendation-job.dto";

@ApiTags("Cancelled Flights")
@ApiBearerAuth("access-token")
@UseGuards(JwtAuthGuard, RbacGuard)
@RequireUserTypes(UserType.AIRLINE)
@Controller("cancelled-flights")
@ApiExtraModels(
  CancelledFlightResponseDto,
  BookingResponseDto,
  CancelledFlightBookingsListResponseDto,
  CancelledFlightListResponseDto,
  CancelledFlightAdminListResponseDto,
  CancelledFlightShortListResponseDto,
  ImportBookingResponseDto,
  FailedBookingListResponseDto,
  HotelAllocationsDto,
  HotelAllocationProgressDto,
  CancelledFlightHotelBookingListResponseDto,
  HotelSummaryCancelledFlightResponseDto,
  HotelBookingDetailResponseDto,
  CancelledFlightsSummaryResponseDto,
)
export class CancelledFlightsController {
  private readonly context = "CancelledFlightsController";

  constructor(
    private readonly service: CancelledFlightsService,
    private readonly hotelAllocationService: HotelAllocationService,
    private readonly hotelSplitPreviewService: HotelSplitPreviewService,
    private readonly recommendationJobService: RecommendationJobService,
    private readonly recommendationJobProcessor: RecommendationJobProcessor,
  ) {}

  // ── GET /cancelled-flights ───────────────────────────────────────────────
  @Get("/")
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "List cancelled flights",
    description:
      "Returns paginated cancelled flights with optional filters: status, search, airlineId, startDate, endDate (cancellation date as YYYY-MM-DD, both inclusive). Platform users can view all airlines and can filter by airlineId; airline users only see flights for their own airline. shorten=true (default false) returns each cancelled flight as id, flightNumber and cancellationDate only, for dropdowns; filters and pagination work the same.",
  })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        requestId: { type: "string", example: REQUEST_ID_EXAMPLE },
        timestamp: { type: "string", example: TIMESTAMP_EXAMPLE },
        message: {
          type: "string",
          example: "Cancelled flights fetched successfully",
        },
        data: {
          oneOf: [
            { $ref: "#/components/schemas/CancelledFlightListResponseDto" },
            {
              $ref: "#/components/schemas/CancelledFlightAdminListResponseDto",
            },
            {
              $ref: "#/components/schemas/CancelledFlightShortListResponseDto",
            },
          ],
        },
      },
    },
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema("/api/v1/cancelled-flights"),
  })
  @ApiUnauthorizedResponse({
    schema: createUnauthorizedErrorSchema(
      "/api/v1/cancelled-flights",
      "Unauthorized",
    ),
  })
  async listCancelledFlights(
    @Req() req: AuthenticatedRequest,
    @Query() query: GetCancelledFlightsQueryDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<
    BaseResponseDto<
      | CancelledFlightListResponseDto
      | CancelledFlightAdminListResponseDto
      | CancelledFlightShortListResponseDto
    >
  > {
    requestLogger.info("Listing cancelled flights", {
      context: this.context,
      query,
      user: req.user,
    });
    const data = await this.service.listCancelledFlights(
      req.user,
      query,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Cancelled flights fetched successfully",
    );
  }

  // ── GET /cancelled-flights/summary ───────────────────────────────────────
  // Registered before ":id/..." routes so "summary" isn't swallowed by them.
  @Get("summary")
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: [AirlineAsset.CANCELLED_FLIGHTS, AirlineAsset.DASHBOARD],
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Get cancelled flights summary",
    description:
      "Returns aggregate totals (flights, adults, children, bookings, rooms, hotel cost, hotel tax, discount, total cost, platform fee) for cancelled flights matching the same filters as GET /cancelled-flights: status, search, airlineId, startDate, endDate (cancellation date as YYYY-MM-DD, both inclusive). Platform users can view all airlines and can filter by airlineId. Airline users are always scoped to their own airline from the access token: airlineId is ignored, and platformFeePercentage returns their airline's current fee rate. For time-frame dashboard totals use GET /dashboard/airline/summary.",
  })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        requestId: { type: "string", example: REQUEST_ID_EXAMPLE },
        timestamp: { type: "string", example: TIMESTAMP_EXAMPLE },
        message: {
          type: "string",
          example: "Cancelled flights summary fetched successfully",
        },
        data: { $ref: getSchemaPath(CancelledFlightsSummaryResponseDto) },
      },
    },
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema("/api/v1/cancelled-flights/summary"),
  })
  @ApiUnauthorizedResponse({
    schema: createUnauthorizedErrorSchema(
      "/api/v1/cancelled-flights/summary",
      "Unauthorized",
    ),
  })
  async getCancelledFlightsSummary(
    @Req() req: AuthenticatedRequest,
    @Query() query: GetCancelledFlightsSummaryQueryDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightsSummaryResponseDto>> {
    const data = await this.service.getCancelledFlightsSummary(
      req.user,
      query,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Cancelled flights summary fetched successfully",
    );
  }

  // ── POST /cancelled-flights ──────────────────────────────────────────────
  @Post("/")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Create a cancelled flight record",
    description:
      "Creates a new cancelled flight with status = draft. Departure and arrival airports must differ. cancellationDate, checkInDate and checkOutDate are calendar dates (YYYY-MM-DD, no timezone). Stay rules (400 when broken): check-in today or later at the departure airport (its own timezone); check-in on or after the cancellation date; check-out after check-in; at most STAY_MAX_NIGHTS nights (default 7); check-in at most STAY_MAX_CHECK_IN_DAYS_AHEAD days ahead (default 30).",
  })
  @ApiCreatedResponse({
    schema: {
      allOf: [
        {
          properties: {
            success: { type: "boolean", example: true },
            requestId: { type: "string", example: REQUEST_ID_EXAMPLE },
            timestamp: { type: "string", example: TIMESTAMP_EXAMPLE },
            message: { type: "string", example: "Cancelled flight created" },
            data: {
              $ref: "#/components/schemas/CancelledFlightResponseDto",
            },
          },
        },
      ],
    },
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema("/api/v1/cancelled-flights"),
  })
  @ApiUnauthorizedResponse({
    schema: createUnauthorizedErrorSchema(
      "/api/v1/cancelled-flights",
      "Unauthorized",
    ),
  })
  async createCancelledFlight(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateCancelledFlightDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightResponseDto>> {
    const user = req.user;
    const airlineId = user.airlineId;
    if (!airlineId) {
      requestLogger.warn(
        "Authenticated user does not have an associated airlineId",
        { context: this.context, userId: user.sub },
      );
      throw new BadRequestException(
        "Authenticated user does not have an associated airlineId",
      );
    }
    const data = await this.service.createCancelledFlight(
      airlineId,
      dto,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, "Cancelled flight created");
  }

  // ── PATCH /cancelled-flights/:id ─────────────────────────────────────────
  @Patch(":id")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Update a cancelled flight record",
    description:
      "Partially updates a cancelled flight (draft or in_progress only). Departure and arrival airports must differ if both are set. When cancellationDate, checkInDate, checkOutDate or departureAirportId is sent, the stay rules of the create endpoint are checked on the new values combined with the stored ones; other edits do not re-check the stay.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id",
      "Cancelled flight not found",
    ),
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema("/api/v1/cancelled-flights/:id"),
  })
  async updateCancelledFlight(
    @Param("id", ParseIntPipe) id: number,
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateCancelledFlightDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightResponseDto>> {
    const airlineId = req.user.airlineId;
    if (!airlineId) {
      requestLogger.warn(
        "Authenticated user does not have an associated airlineId",
        { context: this.context, userId: req.user.sub },
      );
      throw new BadRequestException(
        "Authenticated user does not have an associated airlineId",
      );
    }

    const data = await this.service.updateCancelledFlight(
      id,
      airlineId,
      dto,
      requestId,
      requestLogger,
    );

    return BaseResponseDto.success(data, requestId, "Cancelled flight updated");
  }

  // ── POST /cancelled-flights/:id/bookings ────────────────────────────────
  @Post(":id/bookings")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Add a booking to a cancelled flight",
    description:
      "Manually adds a single booking. PNR must be unique per flight.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiCreatedResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        requestId: { type: "string", example: REQUEST_ID_EXAMPLE },
        timestamp: { type: "string", example: TIMESTAMP_EXAMPLE },
        message: { type: "string", example: "Booking added" },
        data: { $ref: "#/components/schemas/BookingResponseDto" },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings",
      "Cancelled flight not found",
    ),
  })
  @ApiConflictResponse({
    schema: createConflictErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings",
      "PNR already exists",
    ),
  })
  async addBooking(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Body() dto: CreateBookingDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<BookingResponseDto>> {
    const data = await this.service.addBooking(
      id,
      req.user,
      dto,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, "Booking added");
  }

  // ── POST /cancelled-flights/:id/bookings/import ─────────────────────────
  @Post(":id/bookings/import")
  @HttpCode(HttpStatus.OK)
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @UseInterceptors(FileInterceptor("file"))
  @ApiOperation({
    summary: "Import bookings from a CSV file",
    description:
      "Validates every row on its own (same rules as adding a booking). Valid rows are imported; invalid rows are kept as failed bookings with row-level errors, to fix or delete via /booking-import-failures. Only a file that can't be read as a bookings CSV (no header, unknown or missing columns, no rows) is rejected as a whole. Format: docs/bookings-csv-import.md.",
  })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      properties: {
        file: { type: "string", format: "binary" },
      },
    },
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        requestId: { type: "string", example: REQUEST_ID_EXAMPLE },
        timestamp: { type: "string", example: TIMESTAMP_EXAMPLE },
        message: { type: "string", example: "Bookings imported successfully" },
        data: { $ref: "#/components/schemas/ImportBookingResponseDto" },
      },
    },
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/import",
    ),
  })
  async importBookings(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @UploadedFile()
    file: { buffer: Buffer; originalname: string; mimetype: string },
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<ImportBookingResponseDto>> {
    if (!file) {
      requestLogger.warn("Booking import attempted without a file", {
        context: this.context,
        cancelledFlightId: id,
      });
      throw new BadRequestException("File is required");
    }
    const ext = file.originalname?.split(".").pop()?.toLowerCase();
    const allowedMimes = ["text/csv", "application/csv"];
    if (ext !== "csv" && !allowedMimes.includes(file.mimetype)) {
      requestLogger.warn("Booking import rejected: unsupported file type", {
        context: this.context,
        cancelledFlightId: id,
        originalname: file.originalname,
        mimetype: file.mimetype,
      });
      throw new BadRequestException("Only .csv files are accepted");
    }
    const data = await this.service.importBookings(
      id,
      req.user,
      file,
      requestId,
      requestLogger,
    );
    const { validBookings, skippedBookings, errorBookings } = data.summary;
    const message = [
      `${validBookings} booking(s) imported`,
      ...(skippedBookings > 0 ? [`${skippedBookings} already added`] : []),
      ...(errorBookings > 0 ? [`${errorBookings} failed`] : []),
    ].join(", ");
    return BaseResponseDto.success(data, requestId, message);
  }

  // ── GET /cancelled-flights/:id/booking-import-failures ──────────────────
  @Get(":id/booking-import-failures")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "List failed bookings from CSV imports",
    description:
      "Rows that failed validation, with their values and row-level errors. They block confirming passenger details until fixed or deleted.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: { $ref: getSchemaPath(FailedBookingListResponseDto) },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/booking-import-failures",
      "Cancelled flight not found",
    ),
  })
  async listImportFailures(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<FailedBookingListResponseDto>> {
    const data = await this.service.listImportFailures(
      id,
      req.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Failed bookings fetched successfully",
    );
  }

  // ── POST /cancelled-flights/:id/booking-import-failures/:failureId/resolve ─
  @Post(":id/booking-import-failures/:failureId/resolve")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Fix a failed booking",
    description:
      "Saves the corrected values as a booking (same rules as adding one) and removes the failed row, together.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "failureId", description: "Failed booking id" })
  @ApiCreatedResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: { $ref: "#/components/schemas/BookingResponseDto" },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/booking-import-failures/:failureId/resolve",
      "Failed booking not found",
    ),
  })
  @ApiConflictResponse({
    schema: createConflictErrorSchema(
      "/api/v1/cancelled-flights/:id/booking-import-failures/:failureId/resolve",
      "PNR already exists",
    ),
  })
  async resolveImportFailure(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("failureId", ParseIntPipe) failureId: number,
    @Body() dto: CreateBookingDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<BookingResponseDto>> {
    const data = await this.service.resolveImportFailure(
      id,
      req.user,
      failureId,
      dto,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, "Booking saved");
  }

  // ── DELETE /cancelled-flights/:id/booking-import-failures ───────────────
  @Delete(":id/booking-import-failures")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW, AccessAction.EDIT],
    },
  })
  @ApiOperation({ summary: "Delete all failed bookings of a flight" })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/booking-import-failures",
      "Cancelled flight not found",
    ),
  })
  async deleteAllImportFailures(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.service.deleteImportFailures(
      id,
      req.user,
      undefined,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, data.message);
  }

  // ── DELETE /cancelled-flights/:id/booking-import-failures/:failureId ────
  @Delete(":id/booking-import-failures/:failureId")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW, AccessAction.EDIT],
    },
  })
  @ApiOperation({ summary: "Delete a failed booking" })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "failureId", description: "Failed booking id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/booking-import-failures/:failureId",
      "Failed booking not found",
    ),
  })
  async deleteImportFailure(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("failureId", ParseIntPipe) failureId: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.service.deleteImportFailures(
      id,
      req.user,
      failureId,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, data.message);
  }

  // ── PUT /cancelled-flights/:id/bookings/:bookingId ───────────────────────
  @Patch(":id/bookings/:bookingId")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Update an existing booking",
    description:
      "All fields are optional. If PNR changes, uniqueness per flight is re-validated.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "bookingId", description: "Booking id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId",
      "Booking not found",
    ),
  })
  @ApiConflictResponse({
    schema: createConflictErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId",
      "PNR conflict",
    ),
  })
  async updateBooking(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("bookingId", ParseIntPipe) bookingId: number,
    @Body() dto: UpdateBookingDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.service.updateBooking(
      id,
      req.user,
      bookingId,
      dto,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, "Booking updated");
  }

  // ── DELETE /cancelled-flights/:id/bookings/:bookingId ───────────────────
  @Delete(":id/bookings/:bookingId")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW, AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Delete a booking",
    description: "Hard deletes a booking by ID. Flight and booking must exist.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "bookingId", description: "Booking id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: {
          type: "object",
          properties: {
            message: {
              type: "string",
              example: "Booking deleted successfully",
            },
          },
        },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId",
      "Booking not found",
    ),
  })
  async deleteBooking(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("bookingId", ParseIntPipe) bookingId: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.service.deleteBooking(
      id,
      req.user,
      bookingId,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId);
  }

  // ── GET /cancelled-flights/:id/bookings ──────────────────────────────────
  @Get(":id/bookings")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "List all bookings for a cancelled flight",
    description:
      "Returns summary counts and the full booking list for a flight.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: {
          $ref: getSchemaPath(CancelledFlightBookingsListResponseDto),
        },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings",
      "Cancelled flight not found",
    ),
  })
  async listBookings(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Query() pagination: PaginationQueryDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightBookingsListResponseDto>> {
    const data = await this.service.listBookings(
      id,
      req.user,
      pagination,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Bookings fetched successfully",
    );
  }

  // ── GET /cancelled-flights/:id/review ───────────────────────────────────
  @Get(":id/review")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Review a cancelled flight before hotel allocation",
    description: "Returns full flight details with route, and summary counts.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: {
          $ref: getSchemaPath(ReviewCancelledFlightResponseDto),
        },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/review",
      "Cancelled flight not found",
    ),
  })
  async reviewFlight(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<ReviewCancelledFlightResponseDto>> {
    const data = await this.service.reviewFlight(id, req.user, requestId, requestLogger);
    return BaseResponseDto.success(
      data,
      requestId,
      "Flight review fetched successfully",
    );
  }

  // POST /cancelled-flights/:id/bookings/confirm
  // Confirm the passenger booking details and move the flight status to PASSENGERS_BOOKING_CONFIRMED
  @Post(":id/bookings/confirm")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Confirm passenger booking details",
    description:
      "Confirms that all passenger booking details are correct and moves the flight status to PASSENGERS_BOOKING_CONFIRMED.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/confirm",
      "Cancelled flight not found",
    ),
  })
  async confirmPassengerBookingDetails(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightResponseDto>> {
    const data = await this.service.confirmPassengerBookingDetails(
      id,
      req.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Passenger booking details confirmed",
    );
  }

  // ── GET /cancelled-flights/:id/hotel-summary ───────────────────────────────────
  @Get(":id/hotel-summary")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Get hotel summary for a cancelled flight",
    description:
      "Returns a summary of hotel allocations for a cancelled flight.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: {
          $ref: getSchemaPath(HotelSummaryCancelledFlightResponseDto),
        },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-summary",
      "Cancelled flight not found",
    ),
  })
  async getHotelSummary(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<HotelSummaryCancelledFlightResponseDto>> {
    const data = await this.service.hotelSummaryByFlight(
      id,
      req.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Flight review fetched successfully",
    );
  }

  // ── GET /cancelled-flights/:id/hotel-bookings ──────────────────────────────────
  @Get(":id/hotel-bookings")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "List all hotel bookings for a cancelled flight",
    description:
      "Returns summary counts and the full hotel booking list for a cancelled flight.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: {
          $ref: getSchemaPath(CancelledFlightHotelBookingListResponseDto),
        },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-bookings",
      "Cancelled flight not found",
    ),
  })
  async listHotelBookings(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Query() pagination: PaginationQueryDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightHotelBookingListResponseDto>> {
    requestLogger.info(`Listing hotel bookings for cancelled flight ${id}`, {
      context: this.context,
    });
    const data = await this.service.listHotelBookings(
      id,
      req.user,
      pagination,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel bookings fetched successfully",
    );
  }

  // ── GET /cancelled-flights/:id/hotel-bookings/:hotelBookingId ───────────
  @Get(":id/hotel-bookings/:hotelBookingId")
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Get details of a specific hotel booking",
    description:
      "Returns the flight, passenger booking, and hotel details for a single hotel booking.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "hotelBookingId", description: "Hotel booking id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: {
          $ref: getSchemaPath(HotelBookingDetailResponseDto),
        },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-bookings/:hotelBookingId",
      "Hotel booking not found",
    ),
  })
  async getHotelBookingDetail(
    @Param("id", ParseIntPipe) id: number,
    @Param("hotelBookingId", ParseIntPipe) hotelBookingId: number,
    @Req() req: AuthenticatedRequest,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<HotelBookingDetailResponseDto>> {
    const data = await this.service.getHotelBookingDetail(
      id,
      hotelBookingId,
      req.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel booking details fetched successfully",
    );
  }

  // ── POST /cancelled-flights/:id/hotel-allocations ───────────────────
  @Post(":id/hotel-allocations")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary:
      "Start allocating and booking hotels for all bookings (PNRs) of a cancelled flight",
    description:
      "Validates the flight, claims the allocation run and returns 202 at once; booking continues in the background. Poll GET /:id/hotel-allocations until running is false. Searches supplier availability once, at the airline's largest radius preference, and plans every PNR with the hotel selection algorithm: cabins in order (First, Business, Premium Economy, Economy), each with its airline minimum stars (never lowered); PNRs placed room by room in the nearest radius that still has eligible rooms, each room going to the best-scoring hotel (cost, distance, stars, capacity); all rooms of a PNR in one hotel (a multi-room split as one supplier order when offered). Pay-at-property fees follow the airline's mode (EXCLUDE refuses any rate with a fee). A PNR with no eligible room is failed with the reason, for manual handling. Each PNR is then booked live with the supplier: its chosen hotel first, fallback hotels one at a time, PNRs of one class in parallel. The settings are frozen on the flight at its first run. A PNR is confirmed only after the supplier confirms; unknown outcomes become manual_check and are never rebooked automatically. Idempotent: re-running skips confirmed / manual_check PNRs and retries failed ones (until the flight is paid).",
  })
  @ApiConflictResponse({
    schema: createConflictErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-allocations",
      "Hotel allocation is already running for this flight",
    ),
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-allocations",
      "Cancelled flight not found",
    ),
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-allocations",
    ),
  })
  @ApiServiceUnavailableResponse({
    description:
      "Hotel booking is not enabled on this server. ACTUAL_BOOKING_ENABLED must be set to true in environment configuration.",
  })
  async hotelAllocations(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<HotelAllocationsDto>> {
    if (!config.hotelBooking.enabled) {
      throw new ServiceUnavailableException(
        "Hotel booking is not enabled on this server. Please enable ACTUAL_BOOKING_ENABLED in your environment configuration.",
      );
    }
    requestLogger.info(`Starting hotel allocation for cancelled flight ${id}`, {
      context: this.context,
    });
    const data = await this.hotelAllocationService.startHotelAllocation(
      id,
      request.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, "Hotel allocation started");
  }

  // ── GET /cancelled-flights/:id/hotel-allocations ────────────────────
  @Get(":id/hotel-allocations")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Hotel allocation progress and per-PNR booking results",
    description:
      "Returns whether an allocation run is running, the last run error, per-PNR booking status and totals of confirmed bookings.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-allocations",
      "Cancelled flight not found",
    ),
  })
  async hotelAllocationStatus(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<HotelAllocationsDto>> {
    const data = await this.hotelAllocationService.getHotelAllocationStatus(
      id,
      request.user,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel allocation status retrieved successfully",
    );
  }

  // ── GET /cancelled-flights/:id/hotel-allocations/progress ───────────
  @Get(":id/hotel-allocations/progress")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Lightweight hotel allocation progress for polling",
    description:
      "Returns only run state and per-status PNR counts (no per-PNR results or price totals). Poll this while running is true, then fetch GET /:id/hotel-allocations once for the full results.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiOkResponse({
    schema: {
      properties: {
        success: { type: "boolean", example: true },
        data: { $ref: getSchemaPath(HotelAllocationProgressDto) },
      },
    },
  })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-allocations/progress",
      "Cancelled flight not found",
    ),
  })
  async hotelAllocationProgress(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<HotelAllocationProgressDto>> {
    const data = await this.hotelAllocationService.getHotelAllocationProgress(
      id,
      request.user,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel allocation progress retrieved successfully",
    );
  }

  // ── POST /cancelled-flights/:id/pay ─────────────────────────────────────
  @Post(":id/payment")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  // Hidden from the docs and answering 404 while FLIGHT_PAYMENT_STEP_ENABLED
  // is false: hotels are charged to the wallet as each PNR is booked.
  @ApiExcludeEndpoint(!FLIGHT_PAYMENT_STEP_ENABLED)
  @ApiOperation({
    summary: "Process payment for a cancelled flight",
    description:
      "Processes payment for a cancelled flight after hotel allocation. Flight must be in 'allocated' status.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/payment",
      "Cancelled flight not found",
    ),
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema(
      "/api/v1/cancelled-flights/:id/payment",
    ),
  })
  async processPayment(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightResponseDto>> {
    const data = await this.service.processPayment(
      id,
      req.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Payment processed successfully for cancelled flight",
    );
  }

  // ── POST /cancelled-flights/:id/publish ─────────────────────────────────
  @Post(":id/publish")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Publish a cancelled flight",
    description:
      "Publishes a cancelled flight once every PNR's hotel is booked (and charged to the airline wallet). Flight must be in 'allocated' status (or 'paid' for flights paid with the earlier payment step). Sends a notification email to all passengers.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/publish",
      "Cancelled flight not found",
    ),
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema(
      "/api/v1/cancelled-flights/:id/publish",
    ),
  })
  async publishFlight(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<CancelledFlightResponseDto>> {
    const data = await this.service.publishFlight(id, req.user, requestId, requestLogger);
    return BaseResponseDto.success(
      data,
      requestId,
      "Cancelled flight published successfully",
    );
  }

  // ── GET /cancelled-flights/:id/report ───────────────────────────────────
  @Get(":id/report")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EXPORT],
    },
  })
  @ApiOperation({
    summary:
      "Download the hotel allocation invoice/report for a cancelled flight",
    description:
      "Generates a PDF invoice listing every PNR's hotel allocation (contact, passengers, hotel, rating, rooms, and cost) for the cancelled flight, plus a cost summary. Only available once the flight has reached 'allocated', 'paid', or 'published' status.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiProduces("application/pdf")
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/report",
      "Cancelled flight not found",
    ),
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema("/api/v1/cancelled-flights/:id/report"),
  })
  async downloadHotelAllocationReport(
    @Param("id", ParseIntPipe) id: number,
    @Req() req: AuthenticatedRequest,
    @RequestLogger() requestLogger: Logger,
    @Res() res: Response,
  ): Promise<void> {
    const { fileName, pdf } = await this.service.generateHotelAllocationReport(
      id,
      req.user,
      requestLogger,
    );

    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    });
    res.send(pdf);
  }

  // ── POST /cancelled-flights/:id/hotel-recommendations ───────────────────
  @Post(":id/hotel-recommendations")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary:
      "Generate hotel recommendations for all bookings of a cancelled flight",
    description:
      "Builds preferred/fallback room occupancies per booking, performs a single hotel supplier availability search across deduplicated occupancies, and returns recommendation allocations without creating live hotel bookings.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-recommendations",
      "Cancelled flight not found",
    ),
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema(
      "/api/v1/cancelled-flights/:id/hotel-recommendations",
    ),
  })
  async getFlightHotelRecommendations(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    requestLogger.info(
      `Fetching hotel recommendations for cancelled flight ${id}`,
      { context: this.context },
    );
    const data =
      await this.hotelAllocationService.getHotelRecommendationsForFlight(
        id,
        req.user,
        requestId,
        requestLogger,
      );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel recommendations generated successfully",
    );
  }

  // ── POST /cancelled-flights/:id/hotel-bookings ───────────────────

  // ── GET /cancelled-flights/:id/hotels/:hotelCode ─────────────────────────
  @Get(":id/hotels/:hotelCode")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Hotel details for manual booking",
    description:
      "Static profile of one supplier hotel (the hotelCode from GET .../bookings/:bookingId/hotel-recommendations): name, stars, address, contact, coordinates, distance from the flight's departure airport, image, website, amenities and policies (check-in/out times and rules). Read from our stored hotel content; no availability search. 404 when the flight is not the airline's or no details are stored for the hotel.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "hotelCode", description: "Supplier hotel code" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/hotels/:hotelCode",
      "Details for hotel '7302095' are not available",
    ),
  })
  async getHotelDetails(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("hotelCode") hotelCode: string,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.hotelAllocationService.getHotelDetailsForFlight(
      id,
      hotelCode,
      request.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel details fetched successfully",
    );
  }

  // ── POST /cancelled-flights/plan-preview/hotels ─────────────────────────
  @Post("plan-preview/hotels")
  @HttpCode(HttpStatus.OK)
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Test: all hotels near the airport for a room split (plain geo search)",
    description:
      "For testing; no flight or booking needed. Body: stay dates, airport, residency, one PNR's party (adults, children), room split (rooms) and an optional radius. Makes ONE supplier search around the airport at that radius for the rooms' occupancies and returns every hotel found, nearest first, with its distance from the airport, stars and all rates. No widening, no star filter, no supply buffer; hotels with taxes payable at the hotel and hotels the supplier reports closed (active: false) are included. Read only: nothing is saved, held or booked, and nothing is written to the database. Calls the supplier live (RateHawk: counts against the 10 searches/min shared with allocation).",
  })
  async previewHotels(
    @Body() dto: PlanPreviewHotelsRequestDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.hotelAllocationService.previewHotels(
      dto,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(data, requestId, "Hotels fetched successfully");
  }

  // ── POST /cancelled-flights/plan-preview/splits ─────────────────────────
  @Post("plan-preview/splits")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Test: start a hotel search per room split (runs in the background)",
    description:
      "For testing; no flight needed. Body: stay dates, airport, residency, `distance`, `need` and `splits` (each: the rooms of one allocation and how many allocations need it). Checks the body (400 for an unknown airport or bad dates), then returns 202 with a `requestId` at once and searches in the background: one supplier search per split at exactly `distance` (no widening; splits are independent of each other). need=all: every hotel found for each split, nearest first, with its distance, rates and how many whole sets (one allocation's rooms all in one hotel) it can take. need=recommend: only the best hotels for ceil(allocation × HOTEL_SUPPLY_BUFFER_RATIO) whole sets, ranked as allocation ranks (most stars first, cheapest within the same stars; hotels below HOTEL_SEARCH_MIN_RATE only when no better hotel has rooms). An empty split carries `emptyReason`, and the response message names it. Hotels and rates carry their taxes (`taxesIncluded`, `taxesAtProperty`, `taxPayableAtHotel`). Read the result with GET /cancelled-flights/plan-preview/splits/{requestId}; it is kept for 5 days. Nothing is booked or held; only the preview row is stored. Calls the supplier live (RateHawk: one search per split, counting against the 10 searches/min shared with allocation).",
  })
  async startSplitPreview(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SplitPreviewRequestDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.hotelSplitPreviewService.start(
      dto,
      req.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel split preview started; read it with GET /cancelled-flights/plan-preview/splits/{requestId}",
    );
  }

  // ── GET /cancelled-flights/plan-preview/splits/:requestId ───────────────
  @Get("plan-preview/splits/:requestId")
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Test: read a hotel split preview by its requestId",
    description:
      "The split preview started by POST /cancelled-flights/plan-preview/splits: `status` RUNNING (poll again), COMPLETED (`result` holds each split's hotels or recommended hotels) or FAILED (`error`). 404 when the id is unknown, older than 5 days, or another airline's.",
  })
  @ApiParam({ name: "requestId", description: "requestId returned by the POST" })
  async getSplitPreview(
    @Req() req: AuthenticatedRequest,
    @Param("requestId", ParseUUIDPipe) previewId: string,
    @RequestId() requestId: string,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.hotelSplitPreviewService.get(previewId, req.user);
    return BaseResponseDto.success(
      data,
      requestId,
      HotelSplitPreviewService.messageFor(data),
    );
  }

  // ── POST /cancelled-flights/:id/plan-preview/recommendation/start ───────
  @Post(":id/plan-preview/recommendation/start")
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: "Start async hotel allocation recommendation job",
    description:
      "For testing allocation with long processing times. Starts an async job that plans all the flight's PNRs with the hotel selection algorithm (the airline's radius preferences, minimum stars per cabin and pay-at-property mode; see the synchronous GET /plan-preview/recommendation endpoint). Returns immediately with a jobId to poll. The result structure is identical to the synchronous GET /plan-preview/recommendation endpoint. Read only: nothing is saved, held, charged or booked. Calls the supplier live (RateHawk: counts against the 10 searches/min shared with allocation).",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiCreatedResponse({
    description: "Job started successfully",
    type: StartRecommendationJobResponseDto,
  })
  @ApiBadRequestResponse({
    description: "Invalid request parameters",
  })
  @ApiNotFoundResponse({
    description: "Flight not found",
  })
  async startRecommendationJob(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) flightId: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<StartRecommendationJobResponseDto> {
    // Create the job
    const jobId = await this.recommendationJobService.createJob(flightId);

    // Start background processing
    // Schedule it to run asynchronously without blocking the response
    setImmediate(() => {
      this.recommendationJobProcessor
        .processRecommendation(jobId, flightId, req.user, requestId, requestLogger)
        .catch((error) => {
          requestLogger.error(
            `Error processing recommendation job ${jobId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        });
    });

    return {
      jobId,
      status: 'PENDING',
      message: `Job ${jobId} started. Poll /plan-preview/recommendation/${jobId}`,
    };
  }

  // ── GET /cancelled-flights/plan-preview/recommendation/:jobId ───────────
  @Get("plan-preview/recommendation/:jobId")
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Poll async recommendation job result",
    description:
      "Polls the result of an async recommendation job started by POST /plan-preview/recommendation/start. Returns job status (PENDING, PROCESSING, COMPLETED, FAILED) and the result once completed. The result structure is identical to the synchronous GET /plan-preview/recommendation endpoint. 404 when the job is not found or has expired (after 7 days).",
  })
  @ApiParam({
    name: "jobId",
    description: "Job ID returned by POST /plan-preview/recommendation/start",
  })
  @ApiOkResponse({
    description: "Job details retrieved",
    type: GetRecommendationJobResponseDto,
  })
  @ApiNotFoundResponse({
    description: "Job not found or has expired",
  })
  async getRecommendationJobResult(
    @Param("jobId", ParseUUIDPipe) jobId: string,
  ): Promise<GetRecommendationJobResponseDto> {
    const job = await this.recommendationJobService.getJob(jobId);

    return {
      jobId: job.id,
      status: job.status,
      completedAt: job.completedAt?.toISOString() || undefined,
      result: job.result || undefined,
      errorMessage: job.errorMessage || undefined,
    };
  }

  // ── GET /cancelled-flights/:id/plan-preview/recommendation ──────────────
  @Get(":id/plan-preview/recommendation")
  @RequireUserTypes(UserType.PLATFORM, UserType.AIRLINE)
  @RequireAccessControl({
    platform: {
      asset: PlatformAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Test: what an allocation run would book for this flight (no booking)",
    description:
      "For testing allocation; no body. Plans all the flight's PNRs with the hotel selection algorithm: one supplier search at the airline's largest radius preference; cabins in order (First first), each with its airline minimum stars (never lowered); PNRs placed room by room in the nearest radius that still has eligible rooms (`radiusPreference` 1-3), each room going to the hotel with the best score (cost, distance, stars, capacity; weights per cabin and situation). Pay-at-property fees follow the airline's mode: EXCLUDE removes hotels with a fee; AIRLINE_PAYS and PASSENGER_PAYS score it, and the fees stay in the hotel's currency (`payAtProperty`, `summary.feesPaidByAirline` / `feesPaidByPassengers`), never added to the USD room cost. Returns one entry per room split: its PNRs in booking order, each with `recommended` (hotel, rooms, price, score, factor scores, weights, runner-up) or a `reason` when it could not be placed (unallocated: needs manual handling), then the hotels behind the split's placements; plus `settings`, `summary`, `warnings` and `droppedHotels`. Set HOTEL_SELECTION_ENGINE=legacy to get the previous planner's output instead. Assumes every booking succeeds. Read only: nothing is saved, held, charged or booked. Calls the supplier live (RateHawk: counts against the 10 searches/min shared with allocation). 404 when the flight is not the airline's.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  async previewRecommendation(
    @Req() req: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.hotelAllocationService.previewFlightAllocation(
      id,
      req.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel recommendation computed successfully",
    );
  }

  // ── GET /cancelled-flights/:id/bookings/:bookingId/hotel-recommendations ──
  @Get(":id/bookings/:bookingId/hotel-recommendations")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.VIEW],
    },
  })
  @ApiOperation({
    summary: "Get hotel options for one PNR on a cancelled flight",
    description:
      "Searches hotels with the PNR's room split (or the given one) within the given radius and returns each hotel's total price and rooms for the whole PNR.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight UUID" })
  @ApiParam({ name: "bookingId", description: "Booking UUID" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId/hotel-recommendations",
      "Cancelled flight or booking not found",
    ),
  })
  async getHotelRecommendations(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("bookingId", ParseIntPipe) bookingId: number,
    @Query() query: HotelRecommendationsQueryDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.hotelAllocationService.getHotelRecommendations(
      id,
      bookingId,
      {
        radius: query.radius,
        rooms: query.rooms?.split(",").map((room) => {
          const [adults, children] = room.split("-").map(Number);
          return { adults, children };
        }),
      },
      request.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel options fetched successfully",
    );
  }

  // // ── POST /cancelled-flights/:id/bookings/:bookingId/allocate-hotel ───────
  // @Post(":id/bookings/:bookingId/allocate-hotel")
  // @RequireAccessControl({
  //   airline: {
  //     asset: AirlineAsset.CANCELLED_FLIGHTS,
  //     access: [AccessAction.EDIT],
  //   },
  // })
  // @ApiOperation({
  //   summary: "Allocate a hotel to a passenger booking",
  //   description: "Saves hotel details for a passenger's allocation record.",
  // })
  // @ApiParam({ name: "id", description: "Cancelled flight UUID" })
  // @ApiParam({ name: "bookingId", description: "Booking UUID" })
  // @ApiNotFoundResponse({
  //   schema: createNotFoundErrorSchema(
  //     "/api/v1/cancelled-flights/:id/bookings/:bookingId/allocate-hotel",
  //     "Cancelled flight or booking not found",
  //   ),
  // })
  // async allocateHotel(
  //   @Param("id", ParseIntPipe) id: number,
  //   @Param("bookingId", ParseIntPipe) bookingId: number,
  //   @Body() dto: AllocateHotelDto,
  //   @RequestId() requestId: string,
  // ): Promise<BaseResponseDto<object>> {
  //   const data = await this.service.allocateHotel(
  //     id,
  //     bookingId,
  //     dto,
  //     requestId,
  //   );
  //   return BaseResponseDto.success(
  //     data,
  //     requestId,
  //     "Hotel allocated successfully",
  //   );
  // }

  // ── POST /cancelled-flights/:id/bookings/:bookingId/check-rate ────────────
  @Post(":id/bookings/:bookingId/check-rate")
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Check rate key availability and pricing details",
    description:
      "Re-validates a rate with the active hotel supplier (availability, price, cancellation policies) before booking.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "bookingId", description: "Booking id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId/check-rate",
      "Cancelled flight or booking not found",
    ),
  })
  async checkRate(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("bookingId", ParseIntPipe) bookingId: number,
    @Body() dto: CheckRateRequestDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    const data = await this.hotelAllocationService.checkRate(
      id,
      bookingId,
      dto.rateKey,
      request.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Room rate details retrieved successfully",
    );
  }

  // ── POST /cancelled-flights/:id/bookings/:bookingId/book-hotel ────────────
  @Post(":id/bookings/:bookingId/book-hotel")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireAccessControl({
    airline: {
      asset: AirlineAsset.CANCELLED_FLIGHTS,
      access: [AccessAction.EDIT],
    },
  })
  @ApiOperation({
    summary: "Start a live hotel reservation for the booking",
    description:
      "Records the booking attempt (the PNR shows as in progress) and returns; re-validating the rates and booking with the supplier continue in the background, and the outcome appears in the flight's hotel allocation status. Only for flights that are allocated, paid or published, or for a PNR the allocation run could not place.",
  })
  @ApiParam({ name: "id", description: "Cancelled flight id" })
  @ApiParam({ name: "bookingId", description: "Booking id" })
  @ApiNotFoundResponse({
    schema: createNotFoundErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId/book-hotel",
      "Cancelled flight or booking not found",
    ),
  })
  @ApiConflictResponse({
    schema: createConflictErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId/book-hotel",
      "Booking already has a confirmed hotel reservation, or a booking attempt is in progress or needs checking",
    ),
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema(
      "/api/v1/cancelled-flights/:id/bookings/:bookingId/book-hotel",
    ),
  })
  @ApiServiceUnavailableResponse({
    description:
      "Hotel booking is not enabled on this server. ACTUAL_BOOKING_ENABLED must be set to true in environment configuration.",
  })
  async bookHotel(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseIntPipe) id: number,
    @Param("bookingId", ParseIntPipe) bookingId: number,
    @Body() dto: BookHotelRequestDto,
    @RequestId() requestId: string,
    @RequestLogger() requestLogger: Logger,
  ): Promise<BaseResponseDto<object>> {
    if (!config.hotelBooking.enabled) {
      throw new ServiceUnavailableException(
        "Hotel booking is not enabled on this server. Please enable ACTUAL_BOOKING_ENABLED in your environment configuration.",
      );
    }
    const data = await this.hotelAllocationService.bookHotel(
      id,
      bookingId,
      dto,
      request.user,
      requestId,
      requestLogger,
    );
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel booking started",
    );
  }
}
