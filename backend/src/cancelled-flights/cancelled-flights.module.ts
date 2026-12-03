import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ScheduleModule } from "@nestjs/schedule";
import { AuthModule } from "../auth/auth.module";
import { FinanceModule } from "../finance/finance.module";
import { AirlineEntity } from "../airline/entities/airline.entity";
import { AirportEntity } from "../airline/entities/airport.entity";
import { CancelledFlightEntity } from "./entities/cancelled-flight.entity";
import { BookingEntity } from "./entities/booking.entity";
import { BookingImportFailureEntity } from "./entities/booking-import-failure.entity";
import { HotelAllocationOptionEntity } from "./entities/hotel-allocation-option.entity";
import { HotelBookingEntity } from "./entities/hotel-booking.entity";
import { HotelBookingRoomEntity } from "./entities/hotel-booking-room.entity";
import { HotelRateReplacementEntity } from "./entities/hotel-rate-replacement.entity";
import { HotelEntity } from "./entities/hotel.entity";
import { HotelSplitPreviewEntity } from "./entities/hotel-split-preview.entity";
import { RecommendationJobEntity } from "./entities/recommendation-job.entity";
import { ProviderEntity } from "./entities/provider.entity";
import { SupplierWebhookTokenEntity } from "./entities/supplier-webhook-token.entity";
import { HotelSupplierWebhooksController } from "./hotel-supplier-webhooks.controller";
import { CancelledFlightsController } from "./cancelled-flights.controller";
import { CancelledFlightsService } from "./cancelled-flights.service";
import { HotelAllocationService } from "./hotel-allocation.service";
import { HotelContentService } from "./hotel-content.service";
import { HotelSplitPreviewService } from "./hotel-split-preview.service";
import { RecommendationJobService } from "./recommendation-job.service";
import { RecommendationJobProcessor } from "./recommendation-job.processor";
import { CancelledFlightsRepository } from "./cancelled-flights.repository";
import { AiService } from "../common/ai/ai.service";
import { HOTEL_PROVIDER } from "./hotel-providers/hotel-provider.interface";
import {
  HotelProviderRegistry,
  hotelProviderRegistration,
} from "./hotel-providers/hotel-provider.registry";
import { PdfService } from "../common/pdf/pdf.service";

@Module({
  imports: [
    AuthModule,
    FinanceModule,
    ScheduleModule.forRoot(),
    TypeOrmModule.forFeature([
      CancelledFlightEntity,
      BookingEntity,
      BookingImportFailureEntity,
      ProviderEntity,
      HotelEntity,
      HotelAllocationOptionEntity,
      HotelBookingEntity,
      HotelBookingRoomEntity,
      HotelRateReplacementEntity,
      SupplierWebhookTokenEntity,
      HotelSplitPreviewEntity,
      RecommendationJobEntity,
      AirlineEntity,
      AirportEntity,
    ]),
  ],
  controllers: [CancelledFlightsController, HotelSupplierWebhooksController],
  providers: [
    CancelledFlightsService,
    HotelAllocationService,
    HotelContentService,
    HotelSplitPreviewService,
    RecommendationJobService,
    RecommendationJobProcessor,
    CancelledFlightsRepository,
    AiService,
    ...hotelProviderRegistration,
    PdfService,
  ],
  exports: [
    CancelledFlightsService,
    HotelAllocationService,
    AiService,
    HOTEL_PROVIDER,
    HotelProviderRegistry,
    HotelContentService,
    RecommendationJobService,
    RecommendationJobProcessor,
  ],
})
export class CancelledFlightsModule {}
