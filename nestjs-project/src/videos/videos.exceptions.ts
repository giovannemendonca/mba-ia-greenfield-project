import { DomainException } from '../common/exceptions/domain.exception';

export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class VideoInvalidStateException extends DomainException {
  constructor(message: string) {
    super('VIDEO_INVALID_STATE', 409, message);
  }
}

export class VideoFileTooLargeException extends DomainException {
  constructor(maxBytes: number) {
    super(
      'VIDEO_FILE_TOO_LARGE',
      400,
      `Video file exceeds the maximum size of ${maxBytes} bytes`,
    );
  }
}

export class InvalidVideoContentTypeException extends DomainException {
  constructor() {
    super(
      'INVALID_VIDEO_CONTENT_TYPE',
      400,
      'Content type must be a video/* type',
    );
  }
}

export class InvalidUploadPartsException extends DomainException {
  constructor(message: string) {
    super('INVALID_UPLOAD_PARTS', 400, message);
  }
}
