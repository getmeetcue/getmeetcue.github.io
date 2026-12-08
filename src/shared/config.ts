/** Tunable constants. Change models and timings here. */
export const CONFIG = {
  models: {
    assistant: 'claude-sonnet-5-5',
    fast: 'claude-haiku-5-5',
  },
  audio: { sampleRate: 16_000, chunkMs: 100 },
  stt: {
    model: 'nova-3',
    endpointingMs: 300,
    utteranceEndMs: 1000,
    keepAliveMs: 4000,
    reconnectBaseMs: 500,
    reconnectMaxMs: 15_000,
    /** Audio kept while disconnected and replayed after a reconnect. */
    maxBufferMs: 60_000,
  },
  suggestions: {
    /** Pause after the last speech before we decide whether a hint is needed. */
    debounceMs: 750,
  },
  context: {
    verbatimMs: 10 * 60_000,
    summarizeEveryMs: 5 * 60_000,
    maxVerbatimChars: 60_000,
    chatTurns: 8,
    /** Transcript sent around selected text, each way. */
    selectionWindowMs: 2 * 60_000,
  },
  devices: {
    /** Pause after a device change, as one headset causes several. */
    settleMs: 300,
    /** Pause after a stream has ended by itself. */
    endedMs: 100,
    /** Delays between attempts to open a device; then we wait for the next change. */
    retryMs: [300, 500, 1000, 2000, 4000],
    /** Time for the OS to switch a Bluetooth headset between its profiles. */
    headsetMs: 800,
  },
  speakers: {
    /** Off: everyone on the other side is one speaker. */
    enabled: true,
    /** Voices are compared by cosine similarity. A phrase belongs to a speaker if it is no more than
     *  `sameGap` less like that speaker's phrases than they are like each other. */
    sameGap: 0.2,
    sameMin: 0.3,
    /** Likeness assumed until a speaker has said enough. */
    unknownUnity: 0.5,
    /** How much the speech recognition's opinion shifts that. */
    prior: 0.05,
    /** Speech needed to introduce a new speaker. */
    newVoiceMs: 1500,
    /** Two speakers are one if they differ by less than this, and one is two if by more. */
    mergeGap: 0.08,
    mergeMin: 0.4,
    splitGap: 0.22,
    splitMs: 3000,
    /** A change of voice inside a phrase. */
    changeBelow: 0.35,
    changeMargin: 0.12,
    knownVoice: 0.5,
    pieceMs: 1500,
    maxPieces: 12,
    wholeMs: 10_000,
    /** Shorter phrases do not tell whose voice it is. */
    minMs: 500,
    /** Phrases in line for the background process; beyond that they keep the first guess. */
    maxWaiting: 20,
    audioMs: 120_000,
  },
  attachments: {
    maxBytes: 20 * 1024 * 1024,
    /** Per session. */
    maxCount: 10,
    /** Longest side of an image sent to Claude. */
    imageSide: 1568,
    /** Claude's own limit. */
    maxPdfPages: 600,
    maxTextChars: 600_000,
    /** Of an Office file, unpacked. */
    maxUnzipped: 150 * 1024 * 1024,
    /** Files in context beyond this many tokens make hints noticeably slower. */
    slowTokens: 30_000,
    /** Files smaller than this are not worth a digest. */
    digestTokens: 4000,
    /** Uploaded copies are deleted after the call; should that fail, they expire. */
    uploadExpirySec: 24 * 3600,
    /** Largest file sent along with a request when it could not be uploaded. */
    maxInlineBytes: 8 * 1024 * 1024,
    /** How long a hint, and a typed question, wait for files that are still being uploaded. */
    hintWaitMs: 3000,
    questionWaitMs: 30_000,
  },
  autoEnd: {
    /** How sure the fast model has to be that the meeting is over. */
    confidence: 0.8,
    /** Transcript it judges by. */
    transcriptMs: 2 * 60_000,
    /** No speech for this long after a goodbye: ask the model, and start the countdown. */
    askAfterMs: 4000,
    quietAfterFarewellMs: 15_000,
    /** More words than this after a goodbye mean that the meeting goes on. */
    wordsAfterFarewell: 15,
    farewellCountdownMs: 15_000,
    silenceCountdownMs: 30_000,
    minSilenceMinutes: 1,
    maxSilenceMinutes: 30,
    /** How long a session that has ended by itself can be resumed. */
    resumeMs: 2 * 60_000,
  },
  /** When the user's phrase is taken for the other side's voice, caught by the microphone. */
  echo: {
    threshold: 0.8,
    windowMs: 2000,
    /** Phrases of fewer words have to coincide almost exactly. */
    shortWords: 3,
    shortWindowMs: 500,
    /** How long a suspicious phrase waits for the other side's text. */
    holdMs: 1500,
    /** An echo can come this long after the sound. */
    tailMs: 1000,
    memoryMs: 60_000,
    /** RMS level above which a stream carries sound. */
    soundLevel: 0.003,
  },
  /** Silence on the system stream for this long triggers a "nothing captured" warning. */
  silenceWarningMs: 15_000,
} as const;
