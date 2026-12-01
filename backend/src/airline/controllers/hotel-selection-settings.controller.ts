import { Body, Controller, Get, Put, Req, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  getSchemaPath,
} from "@nestjs/swagger";
import { createBadRequestErrorSchema } from "../../common/constants/swagger.constants";
import { BaseResponseDto } from "../../common/dto/base-response.dto";
import { RequestId } from "../../common/decorators/request-id.decorator";
import { JwtAuthGuard } from "../../auth/guards/jwt-auth.guard";
import { RbacGuard } from "../../auth/guards/rbac.guard";
import { AuthenticatedRequest } from "../../auth/interfaces/authenticated-request.interface";
import {
  RequireAccessControl,
  RequireUserRoles,
  RequireUserTypes,
} from "../../auth/decorators/rbac.decorator";
import {
  AccessAction,
  AirlineAsset,
} from "../../common/constants/access-control.constants";
import { AirlineRole, UserType } from "../../common/constants/user.constants";
import {
  HotelSelectionSettingsResponseDto,
  UpdateHotelSelectionSettingsRequestDto,
} from "../dto/hotel-selection-settings.dto";
import { HotelSelectionSettingsService } from "../services/hotel-selection-settings.service";

@ApiTags("Airline hotel selection settings")
@ApiExtraModels(
  BaseResponseDto,
  HotelSelectionSettingsResponseDto,
  UpdateHotelSelectionSettingsRequestDto,
)
@ApiBearerAuth("access-token")
@UseGuards(JwtAuthGuard, RbacGuard)
@RequireUserTypes(UserType.AIRLINE)
@Controller("airline/settings/hotel-selection")
export class HotelSelectionSettingsController {
  constructor(private readonly service: HotelSelectionSettingsService) {}

  @Get()
  @RequireUserRoles(AirlineRole.AIRLINE_ADMIN, AirlineRole.AIRLINE_STAFF)
  @RequireAccessControl({
    airline: { asset: AirlineAsset.SETTINGS, access: [AccessAction.VIEW] },
  })
  @ApiOperation({
    summary: "Hotel selection settings of the airline",
    description:
      "Returns what the airline changed (overrides) and the settings a hotel allocation run would use (effective): radius preferences, minimum stars per cabin and the pay-at-property mode.",
  })
  @ApiOkResponse({
    schema: {
      allOf: [
        { $ref: getSchemaPath(BaseResponseDto) },
        { properties: { data: { $ref: getSchemaPath(HotelSelectionSettingsResponseDto) } } },
      ],
    },
  })
  async getSettings(
    @Req() request: AuthenticatedRequest,
    @RequestId() requestId: string,
  ): Promise<BaseResponseDto<HotelSelectionSettingsResponseDto>> {
    const data = await this.service.get(request.user.airlineId as number);
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel selection settings fetched",
    );
  }

  @Put()
  @RequireUserRoles(AirlineRole.AIRLINE_ADMIN, AirlineRole.AIRLINE_STAFF)
  @RequireAccessControl({
    airline: { asset: AirlineAsset.SETTINGS, access: [AccessAction.EDIT] },
  })
  @ApiOperation({
    summary: "Replace the airline's hotel selection settings",
    description:
      "Replaces the airline's overrides as a whole: a field that is omitted or null goes back to the platform default. Rejected (400) when radius preferences are not 1-3 ascending whole km up to 70, or minimum stars are outside 1-5. Applies to allocation runs that start afterwards.",
  })
  @ApiBody({ type: UpdateHotelSelectionSettingsRequestDto })
  @ApiOkResponse({
    schema: {
      allOf: [
        { $ref: getSchemaPath(BaseResponseDto) },
        { properties: { data: { $ref: getSchemaPath(HotelSelectionSettingsResponseDto) } } },
      ],
    },
  })
  @ApiBadRequestResponse({
    schema: createBadRequestErrorSchema("/api/v1/airline/settings/hotel-selection"),
  })
  async updateSettings(
    @Req() request: AuthenticatedRequest,
    @Body() dto: UpdateHotelSelectionSettingsRequestDto,
    @RequestId() requestId: string,
  ): Promise<BaseResponseDto<HotelSelectionSettingsResponseDto>> {
    const data = await this.service.update(request.user.airlineId as number, dto);
    return BaseResponseDto.success(
      data,
      requestId,
      "Hotel selection settings updated",
    );
  }
}
