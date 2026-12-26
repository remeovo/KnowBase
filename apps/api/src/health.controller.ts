import {
  Controller,
  Get,
  Header,
  ServiceUnavailableException,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Public } from './modules/common/auth/auth.decorators';

function buildRevision() {
  try {
    const revision = readFileSync(join(__dirname, 'release-revision'), 'utf8');
    if (/^[0-9a-f]{40}\n$/.test(revision) && revision.length === 41)
      return revision.slice(0, -1);
  } catch {
    return undefined;
  }
}

@Controller('health')
export class HealthController {
  private readonly revision = buildRevision();

  @Get()
  @Public()
  getHealth() {
    return {
      status: 'ok',
      service: 'knowbase-api',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('release')
  @Public()
  @Header('Cache-Control', 'no-store')
  getRelease() {
    if (!this.revision)
      throw new ServiceUnavailableException('Release revision unavailable');
    return { revision: this.revision };
  }
}
