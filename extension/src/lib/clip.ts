/** Sentence audio: a saved line's own sound, kept as a small 16 kHz mono WAV (about 32 KB a second). */
/** The rate the voice detector already hears the video at (not imported: that file loads the ONNX runtime). */
const RATE = 16_000;

/** The longest clip kept, seconds: a line is a few seconds; this stops a stuck cue from filling storage. */
export const MAX_CLIP_SECONDS = 15;
export const MAX_CLIP_BYTES = 44 + MAX_CLIP_SECONDS * RATE * 2;

/** 16-bit mono PCM in a WAV file. */
export function toWav(chunks: readonly Int16Array[]): Uint8Array<ArrayBuffer> {
  const samples = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(44 + samples * 2);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  tag(0, 'RIFF');
  v.setUint32(4, 36 + samples * 2, true);
  tag(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'data');
  v.setUint32(40, samples * 2, true);
  let at = 44;
  for (const c of chunks) {
    for (const s of c) {
      v.setInt16(at, s, true);
      at += 2;
    }
  }
  return out;
}

/** What a clip must look like, wherever it came from (a message, a backup file): a small PCM WAV. */
export function isWav(b: Uint8Array): boolean {
  const text = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  return b.length > 44 && b.length <= MAX_CLIP_BYTES && text(0, 4) === 'RIFF' && text(8, 8) === 'WAVEfmt ' && text(36, 4) === 'data';
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const base64ToBytes = (data: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
