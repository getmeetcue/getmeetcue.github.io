import { closeSync, existsSync, openSync, statSync, writeSync } from 'node:fs';
import { CONFIG } from '../../shared/config';

function header(dataBytes: number): Buffer {
  const rate = CONFIG.audio.sampleRate;
  const b = Buffer.alloc(44);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + dataBytes, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(dataBytes, 40);
  return b;
}

/** Streams PCM16 mono to disk. The header is refreshed as it goes, so a crash leaves a playable file. */
export class WavWriter {
  private readonly fd: number;
  private bytes = 0;
  private sinceHeader = 0;

  /** With `append`, goes on with the file if it exists. */
  constructor(path: string, append = false) {
    const size = append && existsSync(path) ? statSync(path).size : 0;
    this.fd = openSync(path, size > 44 ? 'r+' : 'w');
    this.bytes = Math.max(0, size - 44);
    this.writeHeader();
  }

  write(pcm: Buffer): void {
    writeSync(this.fd, pcm, 0, pcm.length, 44 + this.bytes);
    this.bytes += pcm.length;
    this.sinceHeader += pcm.length;
    if (this.sinceHeader > CONFIG.audio.sampleRate * 2 * 5) this.writeHeader();
  }

  close(): void {
    this.writeHeader();
    closeSync(this.fd);
  }

  private writeHeader(): void {
    this.sinceHeader = 0;
    writeSync(this.fd, header(this.bytes), 0, 44, 0);
  }
}
