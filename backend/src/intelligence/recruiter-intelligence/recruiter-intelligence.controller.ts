import { Throttle } from '@nestjs/throttler';
import { RecruiterBulkOutreachService } from './recruiter-bulk-outreach.service';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { IntelligenceOwnerGuard } from '../guards/intelligence-owner.guard';
import { RecruiterDirectoryService } from './recruiter-directory.service';
import { RecruiterMailDiscoveryService } from './recruiter-mail-discovery.service';
import { RecruiterWebDiscoveryService } from './recruiter-web-discovery.service';
import { CV_MAX_BYTES, RecruiterCvService } from './recruiter-cv.service';
import { RecruiterOutreachService } from './recruiter-outreach.service';
import {
  contactTypes,
  emailAddress,
  manualContact,
  parseInput,
  sourceKinds,
} from './recruiter-intelligence.types';

type OwnerRequest = { user: { userId: number } };
const offset = z.coerce.number().int().min(0).max(100_000).default(0);
const contactFilter = z.object({
  q: z.string().max(250).optional(),
  company: z.string().max(250).optional(),
  type: z.enum(contactTypes).optional(),
  source: z.enum(sourceKinds).optional(),
  status: z.enum(['new', 'contacted', 'replied', 'archived']).optional(),
  offset,
});
const sendInput = z.strictObject({
  approved: z.literal(true),
  recipient: emailAddress,
  subject: z
    .string()
    .min(1)
    .max(160)
    .refine((text) => !!text.trim() && !/[\u0000-\u001f\u007f]/.test(text)),
  body: z
    .string()
    .min(1)
    .max(16000)
    .refine((text) => !!text.trim() && !text.includes('\u0000')),
  cvId: z.uuid().nullable(),
});

@Controller('intelligence/recruiters')
@UseGuards(IntelligenceOwnerGuard)
export class RecruiterIntelligenceController {
  constructor(
    private readonly directory: RecruiterDirectoryService,
    private readonly mail: RecruiterMailDiscoveryService,
    private readonly web: RecruiterWebDiscoveryService,
    private readonly cv: RecruiterCvService,
    private readonly outreach: RecruiterOutreachService,
    private readonly bulk: RecruiterBulkOutreachService,
  ) {}

  @Get('contacts')
  list(@Req() req: OwnerRequest, @Query() filters: unknown) {
    return this.directory.list(
      req.user.userId,
      parseInput(contactFilter, filters),
    );
  }
  @Get('overview')
  async overview(@Req() req: OwnerRequest) {
    return {
      ...(await this.directory.overview(req.user.userId)),
      bulkLimit: this.bulk.limit,
    };
  }

  @Get('contacts/page')
  page(@Req() req: OwnerRequest, @Query() filters: unknown) {
    return this.directory.page(
      req.user.userId,
      parseInput(contactFilter, filters),
    );
  }

  @Get('bulk/latest')
  latestBulk(@Req() req: OwnerRequest) {
    return this.bulk.recent(req.user.userId);
  }

  @Post('bulk')
  approveBulk(@Req() req: OwnerRequest, @Body() body: unknown) {
    const input = parseInput(
      z.strictObject({
        id: z.uuid(),
        approved: z.literal(true),
        recipients: z
          .array(
            sendInput.omit({ approved: true }).extend({ contactId: z.uuid() }),
          )
          .min(1)
          .max(50),
      }),
      body,
    );
    return this.bulk.approve(req.user.userId, input.id, input.recipients);
  }

  @Get('bulk/:id')
  bulkStatus(@Req() req: OwnerRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.get(req.user.userId, id);
  }

  @Post('bulk/:id/cancel')
  cancelBulk(@Req() req: OwnerRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.cancel(req.user.userId, id);
  }

  @Throttle({ default: { limit: 55, ttl: 60_000 } })
  @Post('bulk/:id/recipients/:contactId/send')
  submitBulk(
    @Req() req: OwnerRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.strictObject({
        requestId: z.uuid(),
        retry: z.boolean(),
        approved: z.literal(true),
      }),
      body,
    );
    return this.bulk.submit(
      req.user.userId,
      id,
      contactId,
      input.requestId,
      input.retry,
    );
  }

  @Post('contacts/import-existing')
  importExisting(@Req() req: OwnerRequest) {
    return this.directory.importExisting(req.user.userId);
  }
  @Post('contacts')
  save(@Req() req: OwnerRequest, @Body() body: unknown) {
    return this.directory.save(
      req.user.userId,
      parseInput(manualContact, body),
    );
  }
  @Get('contacts/:id')
  detail(@Req() req: OwnerRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.directory.detail(req.user.userId, id);
  }
  @Patch('contacts/:id')
  update(
    @Req() req: OwnerRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.directory.save(
      req.user.userId,
      parseInput(manualContact, body),
      id,
    );
  }
  @Patch('contacts/:id/archive')
  archive(
    @Req() req: OwnerRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.directory.archiveContact(
      req.user.userId,
      id,
      parseInput(z.object({ archived: z.boolean() }), body).archived,
    );
  }

  @Get('discovery')
  async discovery(@Req() req: OwnerRequest) {
    const owner = req.user.userId;
    const [mail, web, daily] = await Promise.all([
      this.mail.status(owner),
      this.web.status(owner),
      this.directory.daily(owner),
    ]);
    return { mail, web, daily };
  }
  @Post('discovery/gmail')
  startScan(@Req() req: OwnerRequest) {
    return this.mail.start(req.user.userId);
  }
  @Post('discovery/web')
  startWeb(@Req() req: OwnerRequest) {
    return this.web.start(req.user.userId);
  }

  @Get('opportunities')
  opportunities(@Req() req: OwnerRequest, @Query() filters: unknown) {
    const query = parseInput(
      z.object({
        kind: z.enum(['job', 'growth']).optional(),
        offset,
        archived: z.enum(['true', 'false']).optional(),
      }),
      filters,
    );
    return this.directory.opportunities(
      req.user.userId,
      query.kind,
      query.offset,
      query.archived === 'true',
    );
  }
  @Patch('opportunities/:id')
  opportunity(
    @Req() req: OwnerRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const patch = parseInput(
      z
        .strictObject({
          archive: z.boolean().optional(),
          processId: z.number().int().positive().optional(),
          createProcess: z.literal(true).optional(),
        })
        .refine((input) => !(input.createProcess && input.processId)),
      body,
    );
    return this.directory.updateOpportunity(req.user.userId, id, patch);
  }

  @Throttle({ default: { limit: 55, ttl: 60_000 } })
  @Post('contacts/:id/draft')
  draft(
    @Req() req: OwnerRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.strictObject({
        language: z.enum(['en', 'he']),
        cvId: z.uuid().nullable(),
        previousDraft: z
          .object({ subject: z.string().max(160), body: z.string().max(16000) })
          .optional(),
      }),
      body,
    );
    return this.outreach.draft(
      req.user.userId,
      id,
      input.language,
      input.cvId,
      input.previousDraft,
    );
  }
  @Post('contacts/:id/send')
  send(
    @Req() req: OwnerRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.outreach.send(req.user.userId, id, parseInput(sendInput, body));
  }

  @Get('cvs')
  cvs(@Req() req: OwnerRequest) {
    return this.cv.list(req.user.userId);
  }
  @Post('cvs')
  @UseInterceptors(
    FileInterceptor('cv', {
      storage: memoryStorage(),
      limits: { fileSize: CV_MAX_BYTES, files: 1, fields: 0, parts: 2 },
    }),
  )
  upload(
    @Req() req: OwnerRequest,
    @UploadedFile()
    file?: { originalname: string; buffer: Buffer; size: number },
  ) {
    return this.cv.upload(req.user.userId, file);
  }
  @Get('cvs/:id')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async download(
    @Req() req: OwnerRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const file = await this.cv.file(req.user.userId, id);
    const filename = encodeURIComponent(file.filename).replace(
      /['()]/g,
      (value) => '%' + value.charCodeAt(0).toString(16),
    );
    return new StreamableFile(file.content, {
      type: file.mime,
      disposition: 'attachment; filename="cv"; filename*=UTF-8\'\'' + filename,
    });
  }
  @Patch('cvs/:id/default')
  defaultCv(@Req() req: OwnerRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.cv.setDefault(req.user.userId, id);
  }
  @Delete('cvs/:id')
  delete(@Req() req: OwnerRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.cv.remove(req.user.userId, id);
  }
}
