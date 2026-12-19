import type { Job } from 'bullmq';
import { VideoProcessingProcessor } from './video-processing.processor';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import type { VideoProcessingJobData } from '../video-queue/video-queue.constants';

const VIDEO_ID = '11111111-1111-4111-8111-111111111111';

function makeJob(attemptsMade = 0, attempts = 3): Job<VideoProcessingJobData> {
  return {
    data: { videoId: VIDEO_ID },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<VideoProcessingJobData>;
}

function makeProcessingVideo(): Video {
  return Object.assign(new Video(), {
    id: VIDEO_ID,
    status: VideoStatus.PROCESSING,
    storage_key: `videos/${VIDEO_ID}/original`,
  });
}

describe('VideoProcessingProcessor', () => {
  let videos: {
    findProcessable: jest.Mock;
    markReady: jest.Mock;
    markFailed: jest.Mock;
  };
  let storage: { presignInternalGet: jest.Mock; putObject: jest.Mock };
  let ffmpeg: { probe: jest.Mock; extractThumbnail: jest.Mock };
  let processor: VideoProcessingProcessor;

  beforeEach(() => {
    videos = {
      findProcessable: jest.fn().mockResolvedValue(makeProcessingVideo()),
      markReady: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    storage = {
      presignInternalGet: jest
        .fn()
        .mockResolvedValue('http://minio:9000/presigned'),
      putObject: jest.fn().mockResolvedValue(undefined),
    };
    ffmpeg = {
      probe: jest
        .fn()
        .mockResolvedValue({ durationSeconds: 10, width: 1280, height: 720 }),
      extractThumbnail: jest.fn().mockResolvedValue(Buffer.from('jpeg')),
    };
    processor = new VideoProcessingProcessor(
      videos as never,
      storage as never,
      ffmpeg as never,
    );
  });

  it('skips jobs whose video is no longer awaiting processing', async () => {
    videos.findProcessable.mockResolvedValue(null);

    await processor.process(makeJob());

    expect(ffmpeg.probe).not.toHaveBeenCalled();
    expect(videos.markReady).not.toHaveBeenCalled();
  });

  it('probes the source, stores the thumbnail and marks the video ready', async () => {
    await processor.process(makeJob());

    expect(ffmpeg.probe).toHaveBeenCalledWith('http://minio:9000/presigned');
    expect(ffmpeg.extractThumbnail).toHaveBeenCalledWith(
      'http://minio:9000/presigned',
      1,
    );
    expect(storage.putObject).toHaveBeenCalledWith(
      `thumbnails/${VIDEO_ID}.jpg`,
      Buffer.from('jpeg'),
      'image/jpeg',
    );
    expect(videos.markReady).toHaveBeenCalledWith(VIDEO_ID, {
      durationSeconds: 10,
      width: 1280,
      height: 720,
      thumbnailKey: `thumbnails/${VIDEO_ID}.jpg`,
    });
  });

  it('takes the thumbnail from the middle of very short videos', async () => {
    ffmpeg.probe.mockResolvedValue({
      durationSeconds: 0.6,
      width: 320,
      height: 240,
    });

    await processor.process(makeJob());

    expect(ffmpeg.extractThumbnail).toHaveBeenCalledWith(
      'http://minio:9000/presigned',
      0.3,
    );
  });

  it('rethrows transient errors so BullMQ retries the job', async () => {
    ffmpeg.probe.mockRejectedValue(new Error('connection reset'));

    await expect(processor.process(makeJob(0, 3))).rejects.toThrow(
      'connection reset',
    );
    expect(videos.markFailed).not.toHaveBeenCalled();
  });

  it('marks the video failed on the last attempt instead of throwing', async () => {
    ffmpeg.probe.mockRejectedValue(new Error('No video stream found in input'));

    await processor.process(makeJob(2, 3));

    expect(videos.markFailed).toHaveBeenCalledWith(
      VIDEO_ID,
      'No video stream found in input',
    );
    expect(videos.markReady).not.toHaveBeenCalled();
  });
});
