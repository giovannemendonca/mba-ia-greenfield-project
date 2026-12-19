import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { VideoProcessingQueue } from '../video-queue/video-processing.queue';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';
import {
  InvalidUploadPartsException,
  InvalidVideoContentTypeException,
  VideoFileTooLargeException,
  VideoInvalidStateException,
  VideoNotFoundException,
} from './videos.exceptions';

const OWNER = 'user-owner';
const OTHER = 'user-other';
const VIDEO_ID = '11111111-1111-4111-8111-111111111111';
const MB = 1024 * 1024;
const GB = 1024 * MB;

function makeVideo(overrides: Partial<Video> = {}): Video {
  return Object.assign(new Video(), {
    id: VIDEO_ID,
    public_id: 'AbCdEf12345',
    user_id: OWNER,
    title: 'Sem título',
    status: VideoStatus.DRAFT,
    storage_key: null,
    upload_id: null,
    content_type: null,
    size_bytes: null,
    ...overrides,
  });
}

describe('VideosService', () => {
  let service: VideosService;
  let repo: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let storage: {
    createMultipartUpload: jest.Mock;
    presignUploadPart: jest.Mock;
    completeMultipartUpload: jest.Mock;
    presignPublicGet: jest.Mock;
  };
  let queue: { enqueueProcessing: jest.Mock };

  beforeEach(async () => {
    repo = {
      create: jest.fn((value: Partial<Video>) =>
        Object.assign(new Video(), value),
      ),
      save: jest.fn((value: Video) =>
        Promise.resolve({ ...value, id: value.id ?? VIDEO_ID }),
      ),
      findOne: jest.fn(),
      update: jest.fn(),
    };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-123'),
      presignUploadPart: jest.fn((_k, _u, n: number) =>
        Promise.resolve(`https://s3/part-${n}`),
      ),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      presignPublicGet: jest.fn((key: string) =>
        Promise.resolve(`https://s3/get/${key}`),
      ),
    };
    queue = { enqueueProcessing: jest.fn().mockResolvedValue(undefined) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repo },
        {
          provide: videoConfig.KEY,
          useValue: {
            partSizeBytes: 64 * MB,
            maxSizeBytes: 10 * GB,
            processingConcurrency: 2,
          },
        },
        { provide: StorageService, useValue: storage },
        { provide: VideoProcessingQueue, useValue: queue },
      ],
    }).compile();

    service = moduleRef.get(VideosService);
  });

  describe('createDraft', () => {
    it('creates a draft with a generated public id and default title', async () => {
      const video = await service.createDraft(OWNER);

      expect(video.status).toBe(VideoStatus.DRAFT);
      expect(video.user_id).toBe(OWNER);
      expect(video.public_id).toMatch(/^[0-9A-Za-z]{11}$/);
      expect(video.title).toBe('Sem título');
    });

    it('uses the trimmed title when provided', async () => {
      const video = await service.createDraft(OWNER, '  Meu vídeo  ');

      expect(video.title).toBe('Meu vídeo');
    });
  });

  describe('planUpload', () => {
    it('uses the configured part size for a regular file', () => {
      expect(service.planUpload(1 * GB)).toEqual({
        partSize: 64 * MB,
        partCount: 16,
      });
    });

    it('grows the part size so a 10GB file stays within 10,000 parts', () => {
      const plan = service.planUpload(10 * GB);

      expect(plan.partCount).toBeLessThanOrEqual(10_000);
      expect(plan.partSize).toBeGreaterThanOrEqual(64 * MB);
    });
  });

  describe('startUpload', () => {
    it('moves a draft to uploading and stores the multipart identifiers', async () => {
      repo.findOne.mockResolvedValue(makeVideo());

      const plan = await service.startUpload(OWNER, VIDEO_ID, {
        fileSize: 1 * GB,
        contentType: 'video/mp4',
      });

      expect(plan).toMatchObject({ uploadId: 'upload-123', partCount: 16 });
      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/original`,
        'video/mp4',
      );
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: VideoStatus.UPLOADING,
          upload_id: 'upload-123',
          size_bytes: 1 * GB,
        }),
      );
    });

    it('rejects files larger than 10GB', async () => {
      repo.findOne.mockResolvedValue(makeVideo());

      await expect(
        service.startUpload(OWNER, VIDEO_ID, {
          fileSize: 10 * GB + 1,
          contentType: 'video/mp4',
        }),
      ).rejects.toBeInstanceOf(VideoFileTooLargeException);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('rejects non-video content types', async () => {
      repo.findOne.mockResolvedValue(makeVideo());

      await expect(
        service.startUpload(OWNER, VIDEO_ID, {
          fileSize: MB,
          contentType: 'image/png',
        }),
      ).rejects.toBeInstanceOf(InvalidVideoContentTypeException);
    });

    it('rejects a video that is not a draft', async () => {
      repo.findOne.mockResolvedValue(makeVideo({ status: VideoStatus.READY }));

      await expect(
        service.startUpload(OWNER, VIDEO_ID, {
          fileSize: MB,
          contentType: 'video/mp4',
        }),
      ).rejects.toBeInstanceOf(VideoInvalidStateException);
    });

    it('hides videos owned by another user as not found', async () => {
      repo.findOne.mockResolvedValue(makeVideo({ user_id: OTHER }));

      await expect(
        service.startUpload(OWNER, VIDEO_ID, {
          fileSize: MB,
          contentType: 'video/mp4',
        }),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('presignParts', () => {
    const uploading = () =>
      makeVideo({
        status: VideoStatus.UPLOADING,
        storage_key: `videos/${VIDEO_ID}/original`,
        upload_id: 'upload-123',
        size_bytes: 128 * MB,
      });

    it('returns one presigned URL per requested part', async () => {
      repo.findOne.mockResolvedValue(uploading());

      const parts = await service.presignParts(OWNER, VIDEO_ID, [1, 2]);

      expect(parts).toEqual([
        { partNumber: 1, url: 'https://s3/part-1' },
        { partNumber: 2, url: 'https://s3/part-2' },
      ]);
    });

    it('rejects part numbers outside the planned range', async () => {
      repo.findOne.mockResolvedValue(uploading());

      await expect(
        service.presignParts(OWNER, VIDEO_ID, [3]),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
    });

    it('rejects duplicate part numbers', async () => {
      repo.findOne.mockResolvedValue(uploading());

      await expect(
        service.presignParts(OWNER, VIDEO_ID, [1, 1]),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
    });

    it('requires the video to be uploading', async () => {
      repo.findOne.mockResolvedValue(makeVideo());

      await expect(
        service.presignParts(OWNER, VIDEO_ID, [1]),
      ).rejects.toBeInstanceOf(VideoInvalidStateException);
    });
  });

  describe('completeUpload', () => {
    const uploading = () =>
      makeVideo({
        status: VideoStatus.UPLOADING,
        storage_key: `videos/${VIDEO_ID}/original`,
        upload_id: 'upload-123',
        size_bytes: 128 * MB,
      });

    it('completes the multipart upload, moves to processing and enqueues the job', async () => {
      repo.findOne.mockResolvedValue(uploading());

      const video = await service.completeUpload(OWNER, VIDEO_ID, [
        { partNumber: 2, etag: '"b"' },
        { partNumber: 1, etag: '"a"' },
      ]);

      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        `videos/${VIDEO_ID}/original`,
        'upload-123',
        [
          { partNumber: 2, etag: '"b"' },
          { partNumber: 1, etag: '"a"' },
        ],
      );
      expect(video.status).toBe(VideoStatus.PROCESSING);
      expect(queue.enqueueProcessing).toHaveBeenCalledWith(VIDEO_ID);
    });

    it('rejects a part list that does not match the planned count', async () => {
      repo.findOne.mockResolvedValue(uploading());

      await expect(
        service.completeUpload(OWNER, VIDEO_ID, [
          { partNumber: 1, etag: '"a"' },
        ]),
      ).rejects.toBeInstanceOf(InvalidUploadPartsException);
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(queue.enqueueProcessing).not.toHaveBeenCalled();
    });
  });

  describe('findPublicReady', () => {
    it('returns playback URLs only for ready videos', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({
          status: VideoStatus.READY,
          storage_key: 'videos/x/original',
          thumbnail_key: 'thumbnails/x.jpg',
          duration_seconds: 12.5,
          width: 1280,
          height: 720,
        }),
      );

      const result = await service.findPublicReady('AbCdEf12345');

      expect(result.streamUrl).toBe('https://s3/get/videos/x/original');
      expect(result.thumbnailUrl).toBe('https://s3/get/thumbnails/x.jpg');
      expect(result.durationSeconds).toBe(12.5);
    });

    it('treats non-ready videos as not found', async () => {
      repo.findOne.mockResolvedValue(
        makeVideo({ status: VideoStatus.PROCESSING }),
      );

      await expect(
        service.findPublicReady('AbCdEf12345'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('markReady / markFailed guards', () => {
    it('only updates a video that is still processing', async () => {
      await service.markReady(VIDEO_ID, {
        durationSeconds: 3,
        width: 640,
        height: 360,
        thumbnailKey: 'thumbnails/x.jpg',
      });

      expect(repo.update).toHaveBeenCalledWith(
        { id: VIDEO_ID, status: VideoStatus.PROCESSING },
        expect.objectContaining({
          status: VideoStatus.READY,
          thumbnail_key: 'thumbnails/x.jpg',
        }),
      );
    });

    it('records the failure reason, truncated to 2000 characters', async () => {
      await service.markFailed(VIDEO_ID, 'x'.repeat(5000));

      const [, changes] = repo.update.mock.calls[0] as [
        unknown,
        { status: VideoStatus; failure_reason: string },
      ];
      expect(changes.status).toBe(VideoStatus.FAILED);
      expect(changes.failure_reason).toHaveLength(2000);
    });
  });
});
