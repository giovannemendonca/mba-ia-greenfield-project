import { S3Client } from '@aws-sdk/client-s3';
import { StorageService } from './storage.service';

const config = {
  endpoint: 'http://minio:9000',
  publicEndpoint: 'http://localhost:10000',
  region: 'us-east-1',
  accessKeyId: 'streamtube',
  secretAccessKey: 'streamtube-secret',
  bucket: 'streamtube-media',
  forcePathStyle: true,
};

function makeClient(endpoint: string): S3Client {
  return new S3Client({
    endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
}

describe('StorageService (presigning)', () => {
  // Presigning is a local computation: no network I/O happens here.
  const service = new StorageService(
    config,
    makeClient(config.endpoint),
    makeClient(config.publicEndpoint),
  );

  it('signs upload-part URLs against the public endpoint the browser uses', async () => {
    const url = new URL(
      await service.presignUploadPart('videos/1/original', 'upload-1', 3),
    );

    expect(url.origin).toBe('http://localhost:10000');
    expect(url.pathname).toBe('/streamtube-media/videos/1/original');
    expect(url.searchParams.get('partNumber')).toBe('3');
    expect(url.searchParams.get('uploadId')).toBe('upload-1');
    expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
  });

  it('adds an attachment Content-Disposition when a download filename is given', async () => {
    const url = new URL(
      await service.presignPublicGet('videos/1/original', {
        attachmentFilename: 'abc.mp4',
      }),
    );

    expect(url.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="abc.mp4"',
    );
  });

  it('keeps streaming URLs without a forced download header', async () => {
    const url = new URL(await service.presignPublicGet('videos/1/original'));

    expect(url.searchParams.has('response-content-disposition')).toBe(false);
  });

  it('signs internal GET URLs against the internal endpoint for the worker', async () => {
    const url = new URL(await service.presignInternalGet('videos/1/original'));

    expect(url.origin).toBe('http://minio:9000');
  });
});
