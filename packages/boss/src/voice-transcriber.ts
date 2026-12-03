// Moved to @prestyj/engine. Shim keeps `../core/voice-transcriber.js`
// imports working.
export {
  setProgressCallback,
  resample,
  downmixToMono,
  decodeOggOpus,
  isModelLoaded,
  transcribeVoice,
  type ProgressCallback,
} from "@prestyj/engine/internal/core/voice-transcriber.js";
