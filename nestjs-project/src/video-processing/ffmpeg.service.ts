import { Injectable } from '@nestjs/common';
import { spawn } from 'child_process';
import { parseProbeOutput, VideoMetadata } from './ffprobe.parser';

export const FFPROBE_BIN = process.env.FFPROBE_PATH || 'ffprobe';
export const FFMPEG_BIN = process.env.FFMPEG_PATH || 'ffmpeg';
export const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

interface RunResult {
  stdout: Buffer;
  stderr: string;
}

/** Runs a binary with an argument array (no shell). Rejects on non-zero exit or timeout. */
export function runCommand(
  bin: string,
  args: string[],
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${bin} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const errText = Buffer.concat(stderr).toString('utf8').trim();
      if (code === 0) {
        resolve({ stdout: Buffer.concat(stdout), stderr: errText });
      } else {
        reject(
          new Error(`${bin} exited with code ${code}: ${errText.slice(-500)}`),
        );
      }
    });
  });
}

@Injectable()
export class FfmpegService {
  /** Reads duration and dimensions. The input can be an HTTP URL: ffprobe uses Range requests. */
  async probe(input: string): Promise<VideoMetadata> {
    const { stdout } = await runCommand(FFPROBE_BIN, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      input,
    ]);
    return parseProbeOutput(stdout.toString('utf8'));
  }

  /** Returns a single JPEG frame taken at `atSeconds`, streamed on stdout (no temporary file). */
  async extractThumbnail(input: string, atSeconds: number): Promise<Buffer> {
    const { stdout } = await runCommand(FFMPEG_BIN, [
      '-v',
      'error',
      '-ss',
      atSeconds.toFixed(3),
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:-2',
      '-f',
      'image2pipe',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ]);
    if (stdout.length === 0) {
      throw new Error('ffmpeg produced an empty thumbnail');
    }
    return stdout;
  }
}
