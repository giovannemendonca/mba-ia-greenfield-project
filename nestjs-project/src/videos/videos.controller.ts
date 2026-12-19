import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Redirect,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import type { JwtPayload } from '../auth/auth.types';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { PresignPartsDto } from './dto/presign-parts.dto';
import { StartUploadDto } from './dto/start-upload.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  async create(@CurrentUser() user: JwtPayload, @Body() dto: CreateVideoDto) {
    const video = await this.videosService.createDraft(user.sub, dto.title);
    return { id: video.id, publicId: video.public_id, status: video.status };
  }

  @Post(':id/upload')
  async startUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StartUploadDto,
  ) {
    const plan = await this.videosService.startUpload(user.sub, id, dto);
    return {
      uploadId: plan.uploadId,
      partSize: plan.partSize,
      partCount: plan.partCount,
      status: plan.video.status,
    };
  }

  @Post(':id/upload/parts')
  @HttpCode(HttpStatus.OK)
  async presignParts(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PresignPartsDto,
  ) {
    const parts = await this.videosService.presignParts(
      user.sub,
      id,
      dto.partNumbers,
    );
    return { parts };
  }

  @Post(':id/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteUploadDto,
  ) {
    const video = await this.videosService.completeUpload(
      user.sub,
      id,
      dto.parts,
    );
    return { id: video.id, status: video.status };
  }

  @Public()
  @Get(':publicId')
  findOne(@Param('publicId') publicId: string) {
    return this.videosService.findPublicReady(publicId);
  }

  @Public()
  @Get(':publicId/download')
  @Redirect(undefined, HttpStatus.FOUND)
  async download(@Param('publicId') publicId: string) {
    return { url: await this.videosService.presignDownload(publicId) };
  }
}
