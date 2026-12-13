#!/usr/bin/env python3
# The words in an audio file, with when each is said: [{"word", "start", "end"}] as JSON on stdout. Run by sound.ts
# under the faster-whisper interpreter in WHISPER_PYTHON.
import json, sys
from faster_whisper import WhisperModel

model = WhisperModel("small.en", device="auto", compute_type="int8_float32")
segments, _ = model.transcribe(sys.argv[1], word_timestamps=True, beam_size=5, condition_on_previous_text=False)
print(json.dumps([{"word": w.word.strip(), "start": round(w.start, 2), "end": round(w.end, 2)}
                  for s in segments if s.no_speech_prob < 0.6 for w in s.words if w.word.strip()]))
