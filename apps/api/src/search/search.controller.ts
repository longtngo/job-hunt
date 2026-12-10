import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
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

  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.searches.update(id, parse(SearchInput, body));
  }

  @Delete(':id') @HttpCode(204) remove(@Param('id', ParseIntPipe) id: number) {
    this.searches.remove(id);
  }

  @Post(':id/run') @HttpCode(202) run(@Param('id', ParseIntPipe) id: number) {
    return this.searches.start(id, 'manual');
  }

  @Get(':id/runs') runs(@Param('id', ParseIntPipe) id: number) {
    return this.searches.runs(id);
  }

  @Get(':id/runs/:runId/hits') runHits(@Param('id', ParseIntPipe) id: number, @Param('runId', ParseIntPipe) runId: number) {
    return this.searches.runHits(id, runId);
  }
}
