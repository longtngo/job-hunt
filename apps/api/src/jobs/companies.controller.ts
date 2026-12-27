import { Controller, Get, Param } from '@nestjs/common';
import { JobsService } from './jobs.service';

@Controller('companies')
export class CompaniesController {
  constructor(private readonly jobs: JobsService) {}

  @Get(':key') company(@Param('key') key: string) {
    return this.jobs.company(key);
  }
}
