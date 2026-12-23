import { Catch, PayloadTooLargeException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { ServerResponse } from 'node:http';

/** Multer's size refusal, worded for the card that shows it. */
@Catch(PayloadTooLargeException)
export class TooBig implements ExceptionFilter {
  catch(_e: PayloadTooLargeException, host: ArgumentsHost) {
    host.switchToHttp().getResponse<ServerResponse & { status(n: number): { json(b: unknown): void } }>().status(413).json({ statusCode: 413, message: 'File is over 10 MB.', error: 'Payload Too Large' });
  }
}
