import { Body, Controller, Delete, Get, Header, HttpCode, Post, Query, Res } from '@nestjs/common';
import { ViewInput } from '@jh/shared';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import { parse } from '../parse';
import { IntegrationsService } from './integrations.service';
import { GreenhouseViewer } from './greenhouse-viewer';
import { LinkedinViewer } from './linkedin-viewer';

const After = z.coerce.number().int().min(0);

@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly svc: IntegrationsService,
    private readonly viewer: LinkedinViewer,
    private readonly gh: GreenhouseViewer,
  ) {}

  @Get() get() {
    return this.svc.get();
  }

  @Post('linkedin') add() {
    this.svc.add();
    return this.svc.get();
  }

  @Delete('linkedin') async remove() {
    await this.svc.remove();
    return this.svc.get();
  }

  @Post('linkedin/check') @HttpCode(202) check() {
    this.svc.startTask('check');
    return this.svc.get();
  }

  @Post('linkedin/profile/read') @HttpCode(202) readProfile() {
    this.svc.startTask('profile');
    return this.svc.get();
  }

  @Post('linkedin/logout') async logout() {
    await this.svc.logout();
    return this.svc.get();
  }

  @Post('linkedin/view') startView() {
    this.viewer.start();
    return this.svc.get();
  }

  /** The newest frame and view state after `after`; 204 when nothing changed within 15 s. */
  @Get('linkedin/view/frame') @Header('Cache-Control', 'no-store') async frame(@Query('after') after: unknown, @Res({ passthrough: true }) res: ServerResponse) {
    const f = await this.viewer.frame(parse(After, after ?? 0));
    if (!f) res.statusCode = 204;
    return f ?? undefined;
  }

  @Post('linkedin/view/input') @HttpCode(204) async input(@Body() body: unknown) {
    await this.viewer.input(parse(ViewInput, body));
  }

  @Delete('linkedin/view') async closeView() {
    await this.viewer.close('delete');
    return this.svc.get();
  }

  @Post('greenhouse') addGreenhouse() {
    this.svc.greenhouseAdd();
    return this.svc.get();
  }

  @Delete('greenhouse') async removeGreenhouse() {
    await this.svc.greenhouseRemove();
    return this.svc.get();
  }

  @Post('greenhouse/check') @HttpCode(202) checkGreenhouse() {
    this.svc.greenhouseCheck();
    return this.svc.get();
  }

  @Post('greenhouse/logout') async logoutGreenhouse() {
    await this.svc.greenhouseLogout();
    return this.svc.get();
  }

  @Post('greenhouse/view') startGreenhouseView() {
    this.svc.greenhouseView();
    return this.svc.get();
  }

  @Get('greenhouse/view/frame') @Header('Cache-Control', 'no-store') async greenhouseFrame(@Query('after') after: unknown, @Res({ passthrough: true }) res: ServerResponse) {
    const f = await this.gh.frame(parse(After, after ?? 0));
    if (!f) res.statusCode = 204;
    return f ?? undefined;
  }

  @Post('greenhouse/view/input') @HttpCode(204) async greenhouseInput(@Body() body: unknown) {
    await this.gh.input(parse(ViewInput, body));
  }

  @Delete('greenhouse/view') async closeGreenhouseView() {
    await this.gh.close('delete');
    return this.svc.get();
  }
}
