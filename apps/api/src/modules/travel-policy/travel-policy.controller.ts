import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AuthUser } from '../auth/auth.types';
import { Roles } from '../common/auth/auth.decorators';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { UserRole } from '../users/entities/user.entity';
import {
  ApprovedTravelPolicyDto,
  TravelPolicyListDto,
  TravelPolicyQueryDto,
  TravelPolicyRevisionDto,
} from './travel-policy.dto';
import { TravelPolicyService } from './travel-policy.service';
import { TravelPolicyStore } from './travel-policy.store';

@Controller('travel-policies')
export class TravelPolicyController {
  constructor(
    private readonly policies: TravelPolicyService,
    private readonly store: TravelPolicyStore,
  ) {}

  @Post('lookup')
  @HttpCode(200)
  lookup(
    @Body() input: TravelPolicyQueryDto,
    @CurrentUser() user: AuthUser,
    @Res() response: Response,
  ) {
    return this.policies.lookup(input, user, (result) => {
      response.set('Cache-Control', 'private, no-store').json(result);
    });
  }

  @Roles(UserRole.ADMIN)
  @Header('Cache-Control', 'private, no-store')
  @Get()
  list(@Query() input: TravelPolicyListDto, @CurrentUser() user: AuthUser) {
    return this.store.list(user, input.after);
  }

  @Roles(UserRole.ADMIN)
  @Post()
  approve(
    @Body() input: ApprovedTravelPolicyDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.policies.approve(input, user);
  }

  @Roles(UserRole.ADMIN)
  @Put(':id')
  revise(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ApprovedTravelPolicyDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.policies.approve(input, user, id);
  }

  @Roles(UserRole.ADMIN)
  @Post(':id/withdraw')
  withdraw(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: TravelPolicyRevisionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.store.withdraw(user, id, input.revision);
  }
}
