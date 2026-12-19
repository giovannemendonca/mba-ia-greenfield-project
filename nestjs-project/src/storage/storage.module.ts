import { Module } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { S3Client } from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import { STORAGE_CLIENT, STORAGE_PUBLIC_PRESIGNER } from './storage.constants';
import { StorageService } from './storage.service';

function createS3Client(
  endpoint: string,
  cfg: ConfigType<typeof storageConfig>,
): S3Client {
  return new S3Client({
    endpoint,
    region: cfg.region,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    // Avoid default CRC checksums in presigned URLs: browsers PUT parts without a checksum header.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

@Module({
  imports: [ConfigModule.forFeature(storageConfig)],
  providers: [
    {
      provide: STORAGE_CLIENT,
      inject: [storageConfig.KEY],
      useFactory: (cfg: ConfigType<typeof storageConfig>) =>
        createS3Client(cfg.endpoint, cfg),
    },
    {
      provide: STORAGE_PUBLIC_PRESIGNER,
      inject: [storageConfig.KEY],
      useFactory: (cfg: ConfigType<typeof storageConfig>) =>
        createS3Client(cfg.publicEndpoint, cfg),
    },
    StorageService,
  ],
  exports: [StorageService],
})
export class StorageModule {}
