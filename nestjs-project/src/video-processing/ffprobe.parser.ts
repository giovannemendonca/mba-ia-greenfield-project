export interface VideoMetadata {
  durationSeconds: number;
  width: number;
  height: number;
}

interface ProbeStream {
  codec_type?: string;
  width?: number;
  height?: number;
}

interface ProbeOutput {
  format?: { duration?: string };
  streams?: ProbeStream[];
}

/** Parses `ffprobe -print_format json -show_format -show_streams` output. Pure function, no I/O. */
export function parseProbeOutput(json: string): VideoMetadata {
  const data = JSON.parse(json) as ProbeOutput;
  const videoStream = (data.streams ?? []).find(
    (stream) => stream.codec_type === 'video',
  );
  if (!videoStream || !videoStream.width || !videoStream.height) {
    throw new Error('No video stream found in input');
  }

  const durationSeconds = Number(data.format?.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('Could not determine video duration');
  }

  return {
    durationSeconds: Math.round(durationSeconds * 1000) / 1000,
    width: videoStream.width,
    height: videoStream.height,
  };
}
