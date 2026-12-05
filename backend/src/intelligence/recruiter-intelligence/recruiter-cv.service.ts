import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { RecruiterDirectoryService } from './recruiter-directory.service';

export const CV_MAX_BYTES = 8 * 1024 * 1024;
const PDF = 'application/pdf';
const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface StoredCv {
  id: string;
  filename: string;
  mime: string;
  content: Buffer;
}
@Injectable()
export class RecruiterCvService {
  constructor(private readonly directory: RecruiterDirectoryService) {}

  list(owner: number) {
    return this.directory.db.query(
      `SELECT id,filename,mime,octet_length(content) AS bytes,is_default AS "isDefault",created_at AS "createdAt"
       FROM ri_cv WHERE owner_id=$1 ORDER BY is_default DESC, created_at DESC`,
      [owner],
    );
  }

  async file(owner: number, id: string): Promise<StoredCv> {
    const [file]: StoredCv[] = await this.directory.db.query(
      'SELECT id,filename,mime,content FROM ri_cv WHERE owner_id=$1 AND id=$2',
      [owner, id],
    );
    if (!file) throw new NotFoundException('CV file not found');
    return file;
  }

  async upload(
    owner: number,
    file: { originalname: string; buffer: Buffer; size: number } | undefined,
  ) {
    if (!file || file.size === 0 || file.size > CV_MAX_BYTES)
      throw new BadRequestException('Choose a PDF or DOCX file up to 8 MB');
    const name =
      file.originalname
        .split(/[\\/]/)
        .at(-1)
        ?.replace(/[\x00-\x1f\x7f]/g, '')
        .trim() ?? '';
    const extension = name.match(/\.(pdf|docx)$/i)?.[1].toLowerCase();
    const mime =
      extension === 'pdf' &&
      file.buffer.subarray(0, 5).toString('ascii') === '%PDF-'
        ? PDF
        : extension === 'docx' &&
            file.buffer.readUInt8(0) === 0x50 &&
            file.buffer.length > 24 &&
            file.buffer
              .subarray(1, 4)
              .equals(Buffer.from([0x4b, 0x03, 0x04])) &&
            file.buffer.includes(Buffer.from('[Content_Types].xml')) &&
            file.buffer.includes(Buffer.from('word/document.xml'))
          ? DOCX
          : null;
    if (!mime || !name || name.length > 160)
      throw new BadRequestException('Invalid CV file or filename');
    return this.directory.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(1794000001, $1)', [
        owner,
      ]);
      const [{ count }] = await manager.query(
        'SELECT count(*)::int AS count FROM ri_cv WHERE owner_id=$1',
        [owner],
      );
      if (count >= 20)
        throw new ConflictException(
          'Remove a saved CV before uploading another (20 maximum).',
        );
      const [cv] = await manager.query(
        `INSERT INTO ri_cv (owner_id,filename,mime,content,is_default) VALUES ($1,$2,$3,$4,$5)
         RETURNING id,filename,is_default AS "isDefault"`,
        [owner, name, mime, file.buffer, count === 0],
      );
      return cv;
    });
  }

  async setDefault(owner: number, id: string) {
    await this.directory.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(1794000001, $1)', [
        owner,
      ]);
      const found = await manager.query(
        'SELECT id FROM ri_cv WHERE owner_id=$1 AND id=$2',
        [owner, id],
      );
      if (!found.length) throw new NotFoundException('CV file not found');
      await manager.query(
        'UPDATE ri_cv SET is_default=false WHERE owner_id=$1 AND is_default',
        [owner],
      );
      await manager.query(
        'UPDATE ri_cv SET is_default=true WHERE owner_id=$1 AND id=$2',
        [owner, id],
      );
    });
    return { id };
  }

  async remove(owner: number, id: string) {
    await this.directory.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(1794000001, $1)', [
        owner,
      ]);
      const [file] = await manager.query(
        'SELECT is_default FROM ri_cv WHERE owner_id=$1 AND id=$2',
        [owner, id],
      );
      if (!file) throw new NotFoundException('CV file not found');
      await manager.query('DELETE FROM ri_cv WHERE owner_id=$1 AND id=$2', [
        owner,
        id,
      ]);
      if (file.is_default)
        await manager.query(
          `UPDATE ri_cv SET is_default=true WHERE owner_id=$1 AND id=(
        SELECT id FROM ri_cv WHERE owner_id=$1 ORDER BY created_at DESC,id LIMIT 1)`,
          [owner],
        );
    });
    return { removed: true };
  }
}
