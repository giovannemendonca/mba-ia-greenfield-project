import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { promisify } from 'util';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { User } from '../src/users/entities/user.entity';
import { VideoProcessingModule } from '../src/video-processing/video-processing.module';
import { cleanAllTables } from '../src/test/create-test-data-source';

const execFileAsync = promisify(execFile);
const MB = 1024 * 1024;

interface CreatedVideo {
  id: string;
  publicId: string;
  status: string;
}

interface UploadPlan {
  uploadId: string;
  partSize: number;
  partCount: number;
  status: string;
}

interface PresignResponse {
  parts: { partNumber: number; url: string }[];
}

interface PublicVideoBody {
  publicId: string;
  title: string;
  status: string;
  durationSeconds: number;
  width: number;
  height: number;
  sizeBytes: number;
  streamUrl: string;
  thumbnailUrl: string;
}

/** Typed view of a supertest response body (supertest types it as any). */
function bodyOf<T>(res: { body: unknown }): T {
  return res.body as T;
}

// Small parts so a short sample video still exercises multipart (S3 minimum part size is 5MB).
process.env.UPLOAD_PART_SIZE_MB = '5';
// Tests run inside the nestjs-api container: the browser-facing host is not reachable from there.
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT ?? 'http://minio:9000';

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let jwtService: JwtService;
  let sampleFile: Buffer;
  let workDir: string;

  beforeAll(async () => {
    workDir = join(tmpdir(), `videos-e2e-${randomUUID()}`);
    await fs.mkdir(workDir, { recursive: true });
    const sampleMp4 = join(workDir, 'sample.mp4');
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '0',
      '-pix_fmt',
      'yuv420p',
      sampleMp4,
    ]);
    sampleFile = await fs.readFile(sampleMp4);

    // The worker runs in-process here (VideoProcessingModule), consuming the real BullMQ queue.
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule, VideoProcessingModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    userRepository = dataSource.getRepository(User);
    jwtService = moduleFixture.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
    await fs.rm(workDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createAuthenticatedUser(
    label: string,
  ): Promise<{ id: string; token: string }> {
    const user = await userRepository.save(
      userRepository.create({
        email: `${label}_${randomUUID().slice(0, 8)}@example.com`,
        password: 'not-used-here',
        is_confirmed: true,
      }),
    );
    return {
      id: user.id,
      token: jwtService.sign({ sub: user.id, email: user.email }),
    };
  }

  async function waitForPublicVideo(
    publicId: string,
    timeoutMs = 60_000,
  ): Promise<PublicVideoBody> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await request(app.getHttpServer()).get(`/videos/${publicId}`);
      if (res.status === 200) {
        return bodyOf<PublicVideoBody>(res);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`Video ${publicId} did not become ready in time`);
  }

  it('uploads in parts, processes with the worker, and serves stream and download', async () => {
    const owner = await createAuthenticatedUser('owner');
    const http = request(app.getHttpServer());

    const created = await http
      .post('/videos')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ title: 'Vídeo de teste' })
      .expect(201);
    const { id, publicId } = bodyOf<CreatedVideo>(created);
    expect(publicId).toMatch(/^[0-9A-Za-z]{11}$/);

    const started = await http
      .post(`/videos/${id}/upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ fileSize: sampleFile.length, contentType: 'video/mp4' })
      .expect(201);
    const { partSize, partCount } = bodyOf<UploadPlan>(started);
    expect(partSize).toBe(5 * MB);
    expect(partCount).toBe(Math.ceil(sampleFile.length / partSize));
    expect(partCount).toBeGreaterThan(1);

    const numbers = Array.from({ length: partCount }, (_, i) => i + 1);
    const presigned = await http
      .post(`/videos/${id}/upload/parts`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ partNumbers: numbers })
      .expect(200);

    // The file goes straight to storage: the API never receives these bytes.
    const completedParts: { partNumber: number; etag: string }[] = [];
    for (const { partNumber, url } of bodyOf<PresignResponse>(presigned)
      .parts) {
      const start = (partNumber - 1) * partSize;
      const body = new Uint8Array(
        sampleFile.subarray(
          start,
          Math.min(start + partSize, sampleFile.length),
        ),
      );
      const putRes = await fetch(url, { method: 'PUT', body });
      expect(putRes.status).toBe(200);
      completedParts.push({
        partNumber,
        etag: putRes.headers.get('etag') as string,
      });
    }

    await http
      .post(`/videos/${id}/upload/complete`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ parts: completedParts })
      .expect(202);

    const ready = await waitForPublicVideo(publicId);
    expect(ready.status).toBe('ready');
    expect(ready.width).toBe(1280);
    expect(ready.height).toBe(720);
    expect(ready.durationSeconds).toBeCloseTo(3, 0);
    expect(ready.thumbnailUrl).toEqual(expect.stringContaining('thumbnails/'));

    // Streaming: a Range request returns a partial response.
    const stream = await fetch(ready.streamUrl, {
      headers: { Range: 'bytes=0-999' },
    });
    expect(stream.status).toBe(206);
    expect((await stream.arrayBuffer()).byteLength).toBe(1000);

    // Thumbnail is a real JPEG.
    const thumb = await fetch(ready.thumbnailUrl);
    expect(
      Buffer.from(await thumb.arrayBuffer())
        .subarray(0, 2)
        .toString('hex'),
    ).toBe('ffd8');

    // Download: redirect with attachment disposition.
    const download = await http.get(`/videos/${publicId}/download`).expect(302);
    expect(decodeURIComponent(download.headers.location)).toContain(
      `attachment; filename="${publicId}.mp4"`,
    );
  });

  it('rejects a file larger than 10GB before creating any storage upload', async () => {
    const owner = await createAuthenticatedUser('big');
    const http = request(app.getHttpServer());
    const created = await http
      .post('/videos')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({})
      .expect(201);

    await http
      .post(`/videos/${bodyOf<CreatedVideo>(created).id}/upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ fileSize: 10 * 1024 * 1024 * 1024 + 1, contentType: 'video/mp4' })
      .expect(400);
  });

  it('hides another user video behind 404', async () => {
    const owner = await createAuthenticatedUser('owner2');
    const intruder = await createAuthenticatedUser('intruder');
    const http = request(app.getHttpServer());
    const created = await http
      .post('/videos')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({})
      .expect(201);

    await http
      .post(`/videos/${bodyOf<CreatedVideo>(created).id}/upload`)
      .set('Authorization', `Bearer ${intruder.token}`)
      .send({ fileSize: MB, contentType: 'video/mp4' })
      .expect(404);
  });

  it('requires authentication to create a draft', async () => {
    await request(app.getHttpServer()).post('/videos').send({}).expect(401);
  });

  it('does not expose a draft publicly', async () => {
    const owner = await createAuthenticatedUser('draft');
    const http = request(app.getHttpServer());
    const created = await http
      .post('/videos')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({})
      .expect(201);

    await http
      .get(`/videos/${bodyOf<CreatedVideo>(created).publicId}`)
      .expect(404);
  });
});
