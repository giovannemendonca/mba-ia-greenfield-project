import { IsInt, IsNotEmpty, IsString, Max, Min } from 'class-validator';

// Upper bound matches the 10GB product limit; the service also enforces UPLOAD_MAX_SIZE_BYTES.
const TEN_GIGABYTES = 10 * 1024 * 1024 * 1024;

export class StartUploadDto {
  @IsInt()
  @Min(1)
  @Max(TEN_GIGABYTES)
  fileSize: number;

  @IsString()
  @IsNotEmpty()
  contentType: string;
}
