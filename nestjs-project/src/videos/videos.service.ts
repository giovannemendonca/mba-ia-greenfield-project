import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { VideoProcessingQueue } from '../video-queue/video-processing.queue';
import videoConfig, {
  MAX_S3_PARTS,
  MIN_S3_PART_SIZE_BYTES,
} from '../config/video.config';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  InvalidUploadPartsException,
  InvalidVideoContentTypeException,
  VideoFileTooLargeException,
  VideoInvalidStateException,
  VideoNotFoundException,
} from './videos.exceptions';

const DEFAULT_TITLE = 'Sem título';
const MAX_PRESIGN_BATCH = 100;
const MAX_PUBLIC_ID_ATTEMPTS = 5;
const UNIQUE_VIOLATION = '23505';

export interface UploadPlan {
  uploadId: string;
  partSize: number;
  partCount: number;
}

export interface PublicVideo {
  publicId: string;
  title: string;
  status: VideoStatus;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  streamUrl: string;
  thumbnailUrl: string | null;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videos: Repository<Video>,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
    private readonly storage: StorageService,
    private readonly processingQueue: VideoProcessingQueue,
  ) {}

  async createDraft(userId: string, title?: string): Promise<Video> {
    for (let attempt = 1; attempt <= MAX_PUBLIC_ID_ATTEMPTS; attempt++) {
      try {
        return await this.videos.save(
          this.videos.create({
            user_id: userId,
            public_id: generatePublicId(),
            title: title?.trim() || DEFAULT_TITLE,
            status: VideoStatus.DRAFT,
          }),
        );
      } catch (error) {
        const collided =
          error instanceof QueryFailedError &&
          (error.driverError as { code?: string }).code === UNIQUE_VIOLATION;
        if (!collided || attempt === MAX_PUBLIC_ID_ATTEMPTS) {
          throw error;
        }
      }
    }
    throw new Error('unreachable');
  }

  /** Computes the multipart layout. S3 requires parts >= 5MB (except the last) and at most 10,000 parts. */
  planUpload(fileSize: number): { partSize: number; partCount: number } {
    const partSize = Math.max(
      this.config.partSizeBytes,
      MIN_S3_PART_SIZE_BYTES,
      Math.ceil(fileSize / MAX_S3_PARTS),
    );
    return { partSize, partCount: Math.ceil(fileSize / partSize) };
  }

  async startUpload(
    userId: string,
    videoId: string,
    input: { fileSize: number; contentType: string },
  ): Promise<UploadPlan & { video: Video }> {
    const video = await this.findOwned(userId, videoId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoInvalidStateException('Upload can only start from draft');
    }
    if (!input.contentType.startsWith('video/')) {
      throw new InvalidVideoContentTypeException();
    }
    if (input.fileSize > this.config.maxSizeBytes) {
      throw new VideoFileTooLargeException(this.config.maxSizeBytes);
    }

    const storageKey = `videos/${video.id}/original`;
    const { partSize, partCount } = this.planUpload(input.fileSize);
    const uploadId = await this.storage.createMultipartUpload(
      storageKey,
      input.contentType,
    );

    video.status = VideoStatus.UPLOADING;
    video.storage_key = storageKey;
    video.upload_id = uploadId;
    video.content_type = input.contentType;
    video.size_bytes = input.fileSize;
    const saved = await this.videos.save(video);
    return { uploadId, partSize, partCount, video: saved };
  }

  async presignParts(
    userId: string,
    videoId: string,
    partNumbers: number[],
  ): Promise<{ partNumber: number; url: string }[]> {
    const video = await this.findOwned(userId, videoId);
    this.assertUploading(video);
    const partCount = this.planUpload(Number(video.size_bytes)).partCount;

    const unique = [...new Set(partNumbers)];
    if (unique.length !== partNumbers.length) {
      throw new InvalidUploadPartsException('Part numbers must be unique');
    }
    if (unique.length > MAX_PRESIGN_BATCH) {
      throw new InvalidUploadPartsException(
        `At most ${MAX_PRESIGN_BATCH} parts per request`,
      );
    }
    if (unique.some((n) => n < 1 || n > partCount)) {
      throw new InvalidUploadPartsException(
        `Part numbers must be between 1 and ${partCount}`,
      );
    }

    return Promise.all(
      unique.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.presignUploadPart(
          video.storage_key as string,
          video.upload_id as string,
          partNumber,
        ),
      })),
    );
  }

  async completeUpload(
    userId: string,
    videoId: string,
    parts: { partNumber: number; etag: string }[],
  ): Promise<Video> {
    const video = await this.findOwned(userId, videoId);
    this.assertUploading(video);
    const partCount = this.planUpload(Number(video.size_bytes)).partCount;

    const numbers = new Set(parts.map((p) => p.partNumber));
    if (parts.length !== partCount || numbers.size !== partCount) {
      throw new InvalidUploadPartsException(
        `Expected ${partCount} unique parts, received ${parts.length}`,
      );
    }
    if (parts.some((p) => p.partNumber < 1 || p.partNumber > partCount)) {
      throw new InvalidUploadPartsException('Part number out of range');
    }

    await this.storage.completeMultipartUpload(
      video.storage_key as string,
      video.upload_id as string,
      parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })),
    );

    video.status = VideoStatus.PROCESSING;
    const saved = await this.videos.save(video);
    await this.processingQueue.enqueueProcessing(saved.id);
    return saved;
  }

  async findPublicReady(publicId: string): Promise<PublicVideo> {
    const video = await this.videos.findOne({ where: { public_id: publicId } });
    if (!video || video.status !== VideoStatus.READY) {
      throw new VideoNotFoundException();
    }
    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      sizeBytes: video.size_bytes,
      streamUrl: await this.storage.presignPublicGet(
        video.storage_key as string,
      ),
      thumbnailUrl: video.thumbnail_key
        ? await this.storage.presignPublicGet(video.thumbnail_key)
        : null,
    };
  }

  async presignDownload(publicId: string): Promise<string> {
    const video = await this.videos.findOne({ where: { public_id: publicId } });
    if (!video || video.status !== VideoStatus.READY) {
      throw new VideoNotFoundException();
    }
    return this.storage.presignPublicGet(video.storage_key as string, {
      attachmentFilename: `${video.public_id}${extensionFor(video.content_type)}`,
    });
  }

  /** Worker: loads a video only while it is still awaiting processing (idempotency guard). */
  async findProcessable(videoId: string): Promise<Video | null> {
    const video = await this.videos.findOne({ where: { id: videoId } });
    return video && video.status === VideoStatus.PROCESSING ? video : null;
  }

  async markReady(
    videoId: string,
    metadata: {
      durationSeconds: number;
      width: number;
      height: number;
      thumbnailKey: string;
    },
  ): Promise<void> {
    await this.videos.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        thumbnail_key: metadata.thumbnailKey,
        failure_reason: null,
      },
    );
  }

  async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videos.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      { status: VideoStatus.FAILED, failure_reason: reason.slice(0, 2000) },
    );
  }

  private async findOwned(userId: string, videoId: string): Promise<Video> {
    const video = await this.videos.findOne({ where: { id: videoId } });
    if (!video || video.user_id !== userId) {
      // Same response for "not found" and "not yours" to avoid leaking ids.
      throw new VideoNotFoundException();
    }
    return video;
  }

  private assertUploading(video: Video): void {
    if (video.status !== VideoStatus.UPLOADING) {
      throw new VideoInvalidStateException(
        'Video is not waiting for upload parts',
      );
    }
  }
}

function extensionFor(contentType: string | null): string {
  switch (contentType) {
    case 'video/mp4':
      return '.mp4';
    case 'video/webm':
      return '.webm';
    case 'video/quicktime':
      return '.mov';
    default:
      return '';
  }
}
