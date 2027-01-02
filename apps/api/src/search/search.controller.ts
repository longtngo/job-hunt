import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { SearchInput } from '@jh/shared';
import { parse } from '../parse';
import { SearchService } from './search.service';

@Controller('searches')
export class SearchController {
  constructor(private readonly searches: SearchService) {}

  @Get() list() {
    return this.searches.list();
  }

  @Post() create(@Body() body: unknown) {
    return this.searches.create(parse(SearchInput, body));
  }

  @Post('hits/:id/add') addAnyway(@Param('id', ParseIntPipe) id: number) {
    return this.searches.addAnyway(id);
  }

  /** Pass on an over-the-cap search result (backlog 86), and its Undo. Both answer nothing. */
  @Post('hits/:id/pass') @HttpCode(204) pass(@Param('id', ParseIntPipe) id: number) {
    this.searches.pass(id);
  }

  @Delete('hits/:id/pass') @HttpCode(204) unpass(@Param('id', ParseIntPipe) id: number) {
    this.searches.unpass(id);
  }

  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.searches.update(id, parse(SearchInput, body));
  }

  @Delete(':id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.searches.remove(id);
  }

  @Post(':id/run') @HttpCode(202) run(@Param('id', ParseIntPipe) id: number) {
    return this.searches.start(id, 'manual');
  }

  @Get(':id/runs') runs(@Param('id', ParseIntPipe) id: number, @Query('days') days?: string) {
    // Optional window in whole days; anything but a positive integer is a 400 (anchored: no "1x", "1.5", "0", "-1").
    if (days !== undefined && !/^[1-9]\d{0,5}$/.test(days)) throw new BadRequestException('days: must be a positive whole number');
    return this.searches.runs(id, days === undefined ? undefined : Number(days));
  }

  @Get(':id/runs/:runId/hits') runHits(@Param('id', ParseIntPipe) id: number, @Param('runId', ParseIntPipe) runId: number) {
    return this.searches.runHits(id, runId);
  }
}
