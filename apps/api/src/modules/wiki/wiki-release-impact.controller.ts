import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { WikiReleaseImpactService } from './wiki-release-impact.service';

@Controller('documents/:id/release/impact')
export class WikiReleaseImpactController {
  constructor(private readonly impact: WikiReleaseImpactService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  preview(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('contentId', ParseUUIDPipe) contentId: string,
    @CurrentUser() user: AuthUser,
    @Query('after', new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return this.impact.preview(id, contentId, user, after ?? null);
  }
}
