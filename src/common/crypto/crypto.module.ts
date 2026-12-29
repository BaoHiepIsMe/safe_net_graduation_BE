import { Module } from '@nestjs/common';
import { DataSealer } from './data-sealer.service';

@Module({ providers: [DataSealer], exports: [DataSealer] })
export class CryptoModule {}
