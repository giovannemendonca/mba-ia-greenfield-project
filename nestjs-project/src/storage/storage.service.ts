import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../config/storage.config';
import { STORAGE_CLIENT, STORAGE_PUBLIC_PRESIGNER } from './storage.constants';

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

const PRESIGN_TTL_SECONDS = 60 * 60;

@Injectable()
export class StorageService {
  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
    @Inject(STORAGE_CLIENT) private readonly client: S3Client,
    @Inject(STORAGE_PUBLIC_PRESIGNER)
    private readonly publicPresigner: S3Client,
  ) {}

  get bucket(): string {
    return this.config.bucket;
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<string> {
    const response = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!response.UploadId) {
      throw new Error('Storage did not return an upload id');
    }
    return response.UploadId;
  }

  /** Presigned PUT for one part, signed against the public endpoint the browser uses. */
  presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
  ): Promise<string> {
    return getSignedUrl(
      this.publicPresigner,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: PRESIGN_TTL_SECONDS },
    );
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts
            .slice()
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })),
        },
      }),
    );
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  }

  /** Presigned GET for browsers (public endpoint). Optional attachment filename forces download. */
  presignPublicGet(
    key: string,
    options: { attachmentFilename?: string } = {},
  ): Promise<string> {
    return getSignedUrl(
      this.publicPresigner,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: options.attachmentFilename
          ? `attachment; filename="${options.attachmentFilename.replace(/"/g, '')}"`
          : undefined,
      }),
      { expiresIn: PRESIGN_TTL_SECONDS },
    );
  }

  /** Presigned GET on the internal endpoint, used by the worker (ffprobe/ffmpeg read it over HTTP with Range). */
  presignInternalGet(key: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: PRESIGN_TTL_SECONDS },
    );
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }
}
