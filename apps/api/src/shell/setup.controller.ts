import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../config';

/** Whether the setup page's Go to Inbox was pressed. A file in the data folder, not browser storage: that is per origin, and the port changes. */
@Controller('setup')
export class SetupController {
  private file = () => join(readConfig().home, 'setup-done');

  @Get() status() {
    return { done: existsSync(this.file()) };
  }

  @Post('done') @HttpCode(204) done() {
    writeFileSync(this.file(), '1');
  }
}
