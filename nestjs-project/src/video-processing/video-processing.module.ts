import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { VideosModule } from '../videos/videos.module';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingProcessor } from './video-processing.processor';

@Module({
  imports: [VideosModule, StorageModule],
  providers: [FfmpegService, VideoProcessingProcessor],
})
export class VideoProcessingModule {}
