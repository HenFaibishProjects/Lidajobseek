import { Module } from '@nestjs/common';
import { GmailClientService } from './gmail-client.service';

@Module({ providers: [GmailClientService], exports: [GmailClientService] })
export class GmailAccessModule {}
