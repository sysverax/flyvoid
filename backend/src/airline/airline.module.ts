import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuthModule } from "../auth/auth.module";
import { AirlineInvitationController } from "./controllers/airline-invitation.controller";
import { AirlineUserController } from "./controllers/airline-user.controller";
import { AirlineController } from "./controllers/airline.controller";
import { HotelSelectionSettingsController } from "./controllers/hotel-selection-settings.controller";
import { AirlineEntity } from "./entities/airline.entity";
import { AirlineHotelSelectionSettingsEntity } from "./entities/airline-hotel-selection-settings.entity";
import { AirlineUserEntity } from "./entities/airline-user.entity";
import { AirlineInvitationService } from "./services/airline-invitation.service";
import { AirlineUserService } from "./services/airline-user.service";
import { AirlineService } from "./services/airline.service";
import { HotelSelectionSettingsService } from "./services/hotel-selection-settings.service";

@Module({
  imports: [
    AuthModule,
    TypeOrmModule.forFeature([
      AirlineEntity,
      AirlineUserEntity,
      AirlineHotelSelectionSettingsEntity,
    ]),
  ],
  controllers: [
    AirlineUserController,
    AirlineInvitationController,
    HotelSelectionSettingsController,
    AirlineController,
  ],
  providers: [
    AirlineUserService,
    AirlineInvitationService,
    AirlineService,
    HotelSelectionSettingsService,
  ],
})
export class AirlineModule {}
