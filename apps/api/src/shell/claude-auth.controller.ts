import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ClaudeAuthService } from './claude-auth.service';

@Controller('ai/auth')
export class ClaudeAuthController {
  constructor(private readonly auth: ClaudeAuthService) {}

  @Get() status() {
    return this.auth.status();
  }

  @Post('login') @HttpCode(200) login() {
    return this.auth.login();
  }

  @Post('login/code') @HttpCode(204) code(@Body() body: { code?: unknown }) {
    this.auth.submitCode(body?.code as string);
  }

  @Post('login/cancel') @HttpCode(204) cancel() {
    this.auth.cancel();
  }

  @Post('logout') @HttpCode(204) async logout() {
    await this.auth.logout();
  }
}
