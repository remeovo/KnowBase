import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { Roles } from '../common/auth/auth.decorators';
import { CurrentUser } from '../common/auth/current-user.decorator';
import { UserRole } from '../users/entities/user.entity';
import {
  SaveWikiBookDto,
  UpdateWikiBookDto,
  WikiBookCursorDto,
  WikiBookSearchDto,
} from './wiki-book.dto';
import { WikiBookService } from './wiki-book.service';
import { WikiBookSearch } from './wiki-book-search';

@Controller('wiki/books')
export class WikiBookController {
  constructor(
    private readonly books: WikiBookService,
    private readonly searcher: WikiBookSearch,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Query() query: WikiBookCursorDto, @CurrentUser() user: AuthUser) {
    return this.books.list(user, query.before);
  }

  @Get('manage')
  @Roles(UserRole.ADMIN)
  @Header('Cache-Control', 'private, no-store')
  listManaged(
    @Query() query: WikiBookCursorDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.books.list(user, query.before, true);
  }

  @Get('containing/:pageId')
  @Header('Cache-Control', 'private, no-store')
  containing(
    @Param('pageId', ParseUUIDPipe) pageId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.books.containing(pageId.toLowerCase(), user);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.books.get(id, user);
  }

  @Get(':id/manage')
  @Roles(UserRole.ADMIN)
  @Header('Cache-Control', 'private, no-store')
  manage(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.books.manage(id, user);
  }

  @Get(':id/search')
  @Header('Cache-Control', 'private, no-store')
  search(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: WikiBookSearchDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.searcher.search(id, query.q, user);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  create(@Body() input: SaveWikiBookDto, @CurrentUser() user: AuthUser) {
    return this.books.create(input, user);
  }

  @Put(':id')
  @Roles(UserRole.ADMIN)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: UpdateWikiBookDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.books.update(id, input, user);
  }
}
