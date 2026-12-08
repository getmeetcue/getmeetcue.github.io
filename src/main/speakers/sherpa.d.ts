declare module 'sherpa-onnx-node' {
  interface Stream {
    acceptWaveform(w: { sampleRate: number; samples: Float32Array }): void;
    inputFinished(): void;
  }
  export class SpeakerEmbeddingExtractor {
    constructor(c: { model: string; numThreads: number; debug: boolean });
    createStream(): Stream;
    compute(s: Stream, enableExternalBuffer: boolean): Float32Array;
  }
  const sherpa: { SpeakerEmbeddingExtractor: typeof SpeakerEmbeddingExtractor };
  export default sherpa;
}
