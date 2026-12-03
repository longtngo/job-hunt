import { Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Body, Headers, Res } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { ChatService } from './chat.service';

@Controller('jobs/:id/chat')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get() get(@Param('id', ParseIntPipe) id: number) {
    return this.chat.get(id);
  }

  @Post() send(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @Res() res: ServerResponse, @Headers('accept') accept?: string) {
    return this.chat.send(id, body, res, accept);
  }

  @Post('stop') @HttpCode(204) stop(@Param('id', ParseIntPipe) id: number) {
    this.chat.stop(id);
  }

  @Delete() @HttpCode(204) clear(@Param('id', ParseIntPipe) id: number) {
    this.chat.clear(id);
  }
}
