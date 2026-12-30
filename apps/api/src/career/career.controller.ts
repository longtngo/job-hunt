import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { CareerEdit } from '@jh/shared';
import { z } from 'zod';
import { parse } from '../parse';
import { CareerService } from './career.service';

const On = z.strictObject({ on: z.boolean() });

@Controller('career')
export class CareerController {
  constructor(private readonly career: CareerService) {}

  @Get() view() {
    return this.career.view();
  }

  @Post('on') @HttpCode(200) on(@Body() body: unknown) {
    return this.career.setOn(parse(On, body).on);
  }

  @Post('read') @HttpCode(200) read() {
    return this.career.read();
  }

  @Post('stop') @HttpCode(200) stop() {
    return this.career.stop();
  }

  @Post('edit') @HttpCode(200) edit(@Body() body: unknown) {
    return this.career.edit(parse(CareerEdit, body));
  }
}
