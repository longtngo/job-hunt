import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { BrowserInstallService } from './browser-install.service';

@Controller('browser')
export class BrowserController {
  constructor(private readonly install: BrowserInstallService) {}

  @Get() status() {
    return this.install.status();
  }

  @Post('install') @HttpCode(202) start() {
    this.install.install();
    return this.install.status();
  }
}
