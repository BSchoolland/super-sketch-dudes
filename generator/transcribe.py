# The words in audio files, for an agent that can't hear: faster-whisper, one model load for every file given.
# Usage: python3 -E generator/transcribe.py <file>...   prints JSON { "<file>": "<what it says>" } ("" for no words)
import json, os, subprocess, sys
import numpy as np
from faster_whisper import WhisperModel

def samples(f):
    # decoded by ffmpeg, not faster-whisper's PyAV (its newer releases break faster-whisper's decoder)
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], check=True, capture_output=True).stdout
    return np.frombuffer(pcm, np.int16).astype(np.float32) / 32768

model = WhisperModel(os.environ.get("WHISPER_MODEL", "small"), device="cpu", compute_type="int8", cpu_threads=2)
out = {}
for f in sys.argv[1:]:
    segments, _ = model.transcribe(samples(f), beam_size=5, condition_on_previous_text=False)
    # a stretch it barely heard as speech is often Whisper's stock filler ("Thanks for watching!") over music or noise
    out[f] = " ".join(s.text.strip() + (" [unsure: may be noise misheard]" if s.no_speech_prob > 0.4 or s.avg_logprob < -0.8 else "") for s in segments if s.no_speech_prob < 0.8).strip()
print(json.dumps(out))
