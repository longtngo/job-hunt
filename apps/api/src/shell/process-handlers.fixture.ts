// @ts-expect-error Node strips types natively and needs the .ts extension
import { installShellProcessHandlers } from './process-handlers.ts';

installShellProcessHandlers((m) => console.error('LOGGED ' + m));
Promise.reject(new Error('boom'));
