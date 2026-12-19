import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { StorageService } from '../storage/storage.service';
import {
  VIDEO_PROCESSING_QUEUE,
  VideoProcessingJobData,
} from '../video-queue/video-queue.constants';
import { VideosService } from '../videos/videos.service';
import { FfmpegService } from './ffmpeg.service';

const CONCURRENCY = parseInt(
  process.env.VIDEO_PROCESSING_CONCURRENCY || '2',
  10,
);
const THUMBNAIL_MAX_SECONDS = 1;

@Processor(VIDEO_PROCESSING_QUEUE, { concurrency: CONCURRENCY })
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    private readonly videos: VideosService,
    private readonly storage: StorageService,
    private readonly ffmpeg: FfmpegService,
  ) {
    super();
  }

  async process(job: Job<VideoProcessingJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videos.findProcessable(videoId);
    if (!video) {
      // Already processed or no longer awaiting processing (at-least-once delivery).
      this.logger.debug(`Skipping video ${videoId}: not in processing state`);
      return;
    }

    try {
      // ffprobe/ffmpeg read the object over HTTP with Range requests: the file is never fully downloaded.
      const input = await this.storage.presignInternalGet(
        video.storage_key as string,
      );
      const metadata = await this.ffmpeg.probe(input);

      const frame = await this.ffmpeg.extractThumbnail(
        input,
        Math.min(THUMBNAIL_MAX_SECONDS, metadata.durationSeconds / 2),
      );
      const thumbnailKey = `thumbnails/${video.id}.jpg`;
      await this.storage.putObject(thumbnailKey, frame, 'image/jpeg');

      await this.videos.markReady(videoId, { ...metadata, thumbnailKey });
      this.logger.log(`Video ${videoId} processed`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (isLastAttempt) {
        await this.videos.markFailed(videoId, message);
        this.logger.error(`Video ${videoId} failed: ${message}`);
        return;
      }
      // Transient error: rethrow so BullMQ retries with backoff.
      throw error;
    }
  }
}
