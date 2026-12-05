import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ProcessesModule } from './processes/processes.module';
import { InteractionsModule } from './interactions/interactions.module';
import { ReviewsModule } from './reviews/reviews.module';
import { ContactsModule } from './contacts/contacts.module';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { existsSync } from 'fs';
import { ResourcesModule } from './resources/resources.module';
import { AuthModule } from './auth/auth.module';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import config from '../mikro-orm.config';
import { ProfilesModule } from './profiles/profiles.module';
import { AiAssistantModule } from './ai-assistant/ai-assistant.module';
import { RecruitmentAgenciesModule } from './recruitment-agencies/recruitment-agencies.module';
import { TemplatesModule } from './templates/templates.module';
import { AvailabilityModule } from './availability/availability.module';
import { MailCoverageModule } from './mail-coverage/mail-coverage.module';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard } from './auth/auth.guard';
import { APP_GUARD } from '@nestjs/core';
import { IntelligenceModule } from './intelligence/intelligence.module';
import { validateIntelligenceEnvironment } from './intelligence/config/environment';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateIntelligenceEnvironment,
      envFilePath: (() => {
        const backendEnv = join(process.cwd(), 'backend', '.env');
        const rootEnv = join(process.cwd(), '.env');
        const parentBackendEnv = join(process.cwd(), '..', 'backend', '.env');
        if (existsSync(backendEnv)) {
          return backendEnv;
        }
        if (existsSync(parentBackendEnv)) {
          return parentBackendEnv;
        }
        return rootEnv;
      })(),
    }),
    MikroOrmModule.forRoot(config),
    AuthModule,
    ServeStaticModule.forRoot(
      {
        rootPath: (() => {
          const uploadsRoot = join(process.cwd(), 'uploads');
          const uploadsParent = join(process.cwd(), '..', 'uploads');
          return existsSync(uploadsRoot) ? uploadsRoot : uploadsParent;
        })(),
        serveRoot: '/uploads',
      },
      {
        rootPath: (() => {
          const paths = [
            join(process.cwd(), 'ui', 'dist', 'ui', 'browser'),
            join(process.cwd(), '..', 'ui', 'dist', 'ui', 'browser'),
            join(process.cwd(), 'dist', 'public', 'browser'),
            join(process.cwd(), '..', 'dist', 'public', 'browser'),
            join(process.cwd(), 'dist', 'public'),
            join(process.cwd(), '..', 'dist', 'public'),
          ];
          for (const path of paths) {
            if (existsSync(path)) return path;
          }
          return paths[0];
        })(),
                    exclude: ['/api']
                  },
    ),
    ProcessesModule,
    InteractionsModule,
    ReviewsModule,
    ContactsModule,
    ResourcesModule,
    ProfilesModule,
    AiAssistantModule,
    IntelligenceModule,
    RecruitmentAgenciesModule,
    TemplatesModule,
    MailCoverageModule,
    AvailabilityModule,
    ThrottlerModule.forRoot([{
      name: 'default',
      ttl: 60000,
      limit: 20,
    }]),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
})
export class AppModule {}
