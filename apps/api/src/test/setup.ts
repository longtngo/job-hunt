import { Logger } from '@nestjs/common';

// Expected-failure specs make Nest log real ERROR/WARN lines; keep test output pristine.
Logger.overrideLogger(false);
