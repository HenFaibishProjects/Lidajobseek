import { RecruiterBulkOutreachService } from './recruiter-bulk-outreach.service';
import { Module } from '@nestjs/common';
import { ProcessesModule } from '../../processes/processes.module';
import { CompanyIntelligenceModule } from '../company-intelligence/company-intelligence.module';
import { IntelligenceSecurityModule } from '../guards/intelligence-security.module';
import { GmailAccessModule } from '../recruiter-agent/gmail/gmail-access.module';
import { RecruiterIntelligenceController } from './recruiter-intelligence.controller';
import { RecruiterDirectoryService } from './recruiter-directory.service';
import { RecruiterMailDiscoveryService } from './recruiter-mail-discovery.service';
import { JobWatchImportService } from './job-watch-import.service';
import { RecruiterWebDiscoveryService } from './recruiter-web-discovery.service';
import { RecruiterCvService } from './recruiter-cv.service';
import { RecruiterOutreachService } from './recruiter-outreach.service';

@Module({
  imports: [
    IntelligenceSecurityModule,
    GmailAccessModule,
    CompanyIntelligenceModule,
    ProcessesModule,
  ],
  controllers: [RecruiterIntelligenceController],
  providers: [
    RecruiterDirectoryService,
    RecruiterMailDiscoveryService,
    JobWatchImportService,
    RecruiterWebDiscoveryService,
    RecruiterCvService,
    RecruiterOutreachService,
    RecruiterBulkOutreachService,
  ],
  exports: [RecruiterMailDiscoveryService],
})
export class RecruiterIntelligenceModule {}
