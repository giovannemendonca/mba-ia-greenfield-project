import { randomUUID } from 'crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { StorageService } from './storage.service';

/**
 * Runs against the real MinIO from Compose. The tests execute inside the nestjs-api
 * container, so the "public" presigner also targets the internal endpoint (S3_ENDPOINT),
 * the only host that container can reach.
 */
describe('StorageService (integration)', () => {
  const endpoint = process.env.S3_ENDPOINT ?? 'http://minio:9000';
  const cfg = {
    endpoint,
    publicEndpoint: endpoint,
    region: process.env.S3_REGION ?? 'us-east-1',
    accessKeyId: process.env.S3_ACCESS_KEY ?? 'streamtube',
    secretAccessKey: process.env.S3_SECRET_KEY ?? 'streamtube-secret',
    bucket: process.env.S3_BUCKET ?? 'streamtube-media',
    forcePathStyle: true,
  };
  const clientFor = (url: string) =>
    new S3Client({
      endpoint: url,
      region: cfg.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });

  const service = new StorageService(
    cfg,
    clientFor(endpoint),
    clientFor(endpoint),
  );
  const MB = 1024 * 1024;

  it('completes a two-part multipart upload and serves it with Range support', async () => {
    const key = `it-tests/${randomUUID()}/original`;
    const uploadId = await service.createMultipartUpload(key, 'video/mp4');

    const part1 = Buffer.alloc(5 * MB, 1);
    const part2 = Buffer.alloc(1 * MB, 2);
    const etags: { partNumber: number; etag: string }[] = [];
    for (const [index, body] of [part1, part2].entries()) {
      const partNumber = index + 1;
      const url = await service.presignUploadPart(key, uploadId, partNumber);
      const res = await fetch(url, { method: 'PUT', body });
      expect(res.status).toBe(200);
      const etag = res.headers.get('etag');
      expect(etag).toBeTruthy();
      etags.push({ partNumber, etag: etag as string });
    }

    await service.completeMultipartUpload(key, uploadId, etags);

    const getUrl = await service.presignPublicGet(key);
    const ranged = await fetch(getUrl, { headers: { Range: 'bytes=0-9' } });
    expect(ranged.status).toBe(206);
    expect((await ranged.arrayBuffer()).byteLength).toBe(10);
  });

  it('aborts a multipart upload', async () => {
    const key = `it-tests/${randomUUID()}/aborted`;
    const uploadId = await service.createMultipartUpload(key, 'video/mp4');

    await expect(
      service.abortMultipartUpload(key, uploadId),
    ).resolves.toBeUndefined();
  });

  it('stores a thumbnail with putObject and reads it back', async () => {
    const key = `it-tests/${randomUUID()}/thumb.jpg`;
    await service.putObject(
      key,
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      'image/jpeg',
    );

    const res = await fetch(await service.presignPublicGet(key));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
  });
});
