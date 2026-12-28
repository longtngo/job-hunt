import {
  Controller,
  Get,
  Header,
  HttpCode,
  InternalServerErrorException,
  Module,
  Post,
} from '@nestjs/common';
import { pairingCode, type ExtensionPairing } from '@jh/shared';
import { readConfig } from '../config';
import { PairingStore } from './pairing';

/** Shell-token only: a pairing key is refused here by the guard (see PAIRED_ROUTES). */
@Controller('extension-pairing')
export class PairingController {
  constructor(private readonly store: PairingStore) {}

  // no-store on both: the reply carries the key, which must not reach the window's HTTP cache.
  @Get() @Header('Cache-Control', 'no-store') status(): ExtensionPairing {
    // Only while unavailable: reloading a healthy store would mint a new key if the file were gone.
    if (this.store.key === null) {
      try {
        this.store.reload();
      } catch {
        throw new InternalServerErrorException(
          "Couldn't read the pairing file",
        );
      }
    }
    return this.view();
  }

  @Post() @HttpCode(200) @Header('Cache-Control', 'no-store') newCode(): ExtensionPairing {
    this.store.rotate();
    return this.view();
  }

  private view(): ExtensionPairing {
    // Both callers reach here only after a successful load or rotate, so the key is set.
    return {
      code: pairingCode(readConfig().port, this.store.key as string),
      lastUsedAt: this.store.lastUsedAt,
    };
  }
}

/** Desktop-only; AppModule imports this only in shell mode. */
@Module({
  controllers: [PairingController],
  providers: [
    {
      provide: PairingStore,
      useFactory: () => new PairingStore(readConfig().home),
    },
  ],
  exports: [PairingStore],
})
export class PairingModule {}
