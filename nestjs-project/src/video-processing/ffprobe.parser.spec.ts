import { parseProbeOutput } from './ffprobe.parser';

describe('parseProbeOutput', () => {
  it('extracts duration and video dimensions', () => {
    const json = JSON.stringify({
      format: { duration: '12.345678' },
      streams: [
        { codec_type: 'audio' },
        { codec_type: 'video', width: 1920, height: 1080 },
      ],
    });

    expect(parseProbeOutput(json)).toEqual({
      durationSeconds: 12.346,
      width: 1920,
      height: 1080,
    });
  });

  it('throws when there is no video stream', () => {
    const json = JSON.stringify({
      format: { duration: '3' },
      streams: [{ codec_type: 'audio' }],
    });

    expect(() => parseProbeOutput(json)).toThrow(
      'No video stream found in input',
    );
  });

  it('throws when duration is missing or zero', () => {
    const json = JSON.stringify({
      format: { duration: 'N/A' },
      streams: [{ codec_type: 'video', width: 640, height: 360 }],
    });

    expect(() => parseProbeOutput(json)).toThrow(
      'Could not determine video duration',
    );
  });
});
