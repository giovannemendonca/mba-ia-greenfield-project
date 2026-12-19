import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || 'http://localhost:10000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY || 'streamtube',
  secretAccessKey: process.env.S3_SECRET_KEY || 'streamtube-secret',
  bucket: process.env.S3_BUCKET || 'streamtube-media',
  forcePathStyle: (process.env.S3_FORCE_PATH_STYLE || 'true') === 'true',
}));
