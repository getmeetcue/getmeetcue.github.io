// A utility process that turns speech into voice embeddings. Native code and heavy math stay here:
// if it hangs or crashes, the transcription does not notice.
import sherpa from 'sherpa-onnx-node';

const extractor = new sherpa.SpeakerEmbeddingExtractor({
  model: process.argv[2]!,
  numThreads: 1,
  debug: false,
});

function embed(pcm: Uint8Array): Float32Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = new Float32Array(pcm.byteLength >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  const stream = extractor.createStream();
  stream.acceptWaveform({ sampleRate: 16000, samples });
  stream.inputFinished();
  // Electron does not allow native code to hand over its own memory.
  return extractor.compute(stream, false);
}

process.parentPort.on('message', ({ data }: { data: { id: number; pieces: Uint8Array[] } }) => {
  process.parentPort.postMessage({ id: data.id, vectors: data.pieces.map(embed) });
});
