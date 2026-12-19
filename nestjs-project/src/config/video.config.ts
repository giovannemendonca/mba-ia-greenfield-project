import { registerAs } from '@nestjs/config';

export const MIN_S3_PART_SIZE_BYTES = 5 * 1024 * 1024;
export const MAX_S3_PARTS = 10_000;

export default registerAs('video', () => {
  const partSizeMb = parseInt(process.env.UPLOAD_PART_SIZE_MB || '64', 10);
  return {
    partSizeBytes: partSizeMb * 1024 * 1024,
    maxSizeBytes: parseInt(
      process.env.UPLOAD_MAX_SIZE_BYTES || '10737418240',
      10,
    ),
    processingConcurrency: parseInt(
      process.env.VIDEO_PROCESSING_CONCURRENCY || '2',
      10,
    ),
  };
});
