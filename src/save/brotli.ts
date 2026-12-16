// Streaming Brotli decompression for Melvor Idle 2 saves.
//
// The game writes its save through a Brotli stream that it never closes, so the
// compressed bytes have no final (ISLAST) meta-block. One-shot decoders reject
// that as an unexpected EOF. We stream instead and accept everything produced
// once the input is exhausted, the same approach the former Rust decoder used.

export const MAX_COMPRESSED_BYTES = 16 * 1024 * 1024;
export const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
const OUTPUT_CHUNK_BYTES = 1 << 20;

interface StreamResult {
  buf: Uint8Array;
  code: number;
  input_offset: number;
  free?: () => void;
}

/** The subset of the brotli-wasm API this module needs. */
export interface BrotliStreamApi {
  DecompressStream: new () => {
    decompress(input: Uint8Array, outputSize: number): StreamResult;
    free?: () => void;
  };
  BrotliStreamResultCode: { ResultSuccess: number; NeedsMoreInput: number; NeedsMoreOutput: number };
}

export type Decompressor = (compressed: Uint8Array) => Promise<Uint8Array>;

export function streamDecompress(api: BrotliStreamApi, compressed: Uint8Array): Uint8Array {
  if (compressed.length === 0) throw new Error('Save input is empty.');
  if (compressed.length > MAX_COMPRESSED_BYTES) throw new Error('Save input exceeds the maximum compressed size.');

  const stream = new api.DecompressStream();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let offset = 0;
  try {
    for (;;) {
      let result: StreamResult;
      try {
        result = stream.decompress(compressed.subarray(offset), OUTPUT_CHUNK_BYTES);
      } catch {
        throw new Error('Save data contains an invalid Brotli stream.');
      }
      const produced = result.buf;
      const consumed = result.input_offset;
      const code = result.code;
      result.free?.();

      offset += consumed;
      total += produced.length;
      if (total > MAX_DECOMPRESSED_BYTES) throw new Error('Decompressed save exceeds the maximum allowed size.');
      if (produced.length > 0) chunks.push(produced);

      if (code === api.BrotliStreamResultCode.ResultSuccess) {
        if (offset !== compressed.length) throw new Error('Save contains data after the Brotli stream.');
        break;
      }
      // NeedsMoreInput can still arrive with pending output, so keep pulling
      // until a call makes no progress at all.
      if (produced.length === 0 && consumed === 0) {
        if (offset !== compressed.length) throw new Error('Brotli decoder stopped before consuming its input.');
        break;
      }
    }
  } finally {
    stream.free?.();
  }

  const output = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    output.set(chunk, position);
    position += chunk.length;
  }
  return output;
}

let browserApi: Promise<BrotliStreamApi> | null = null;

/** Lazily loads the brotli-wasm web build. Used by the browser app. */
export const browserDecompressor: Decompressor = async (compressed) => {
  browserApi ??= import('brotli-wasm').then((module) => module.default as Promise<BrotliStreamApi>);
  return streamDecompress(await browserApi, compressed);
};
