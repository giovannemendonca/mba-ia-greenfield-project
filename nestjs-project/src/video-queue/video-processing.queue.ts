import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  VIDEO_PROCESSING_QUEUE,
  VideoProcessingJobData,
} from './video-queue.constants';

/**
 * Producer for the video processing queue. The API only enqueues;
 * the consumer runs in the video-worker process.
 */
@Injectable()
export class VideoProcessingQueue {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<VideoProcessingJobData>,
  ) {}

  async enqueueProcessing(videoId: string): Promise<void> {
    // jobId = videoId makes enqueueing idempotent while the job is pending.
    await this.queue.add(
      'process-video',
      { videoId },
      {
        jobId: `video-${videoId}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
      },
    );
  }
}
