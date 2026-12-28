# What an audio file says, with faster-whisper: shared by transcribe.py and whisper-server.py.
import os, subprocess
import numpy as np
from faster_whisper import WhisperModel

def load_model():
    device = os.environ.get("WHISPER_DEVICE", "cpu")
    return WhisperModel(os.environ.get("WHISPER_MODEL", "small"), device=device,
                        compute_type="int8" if device == "cpu" else "float32", cpu_threads=int(os.environ.get("WHISPER_THREADS", "2")))

def pcm(f):
    """16 kHz mono 16-bit samples. Decoded by ffmpeg, not faster-whisper's PyAV (its newer releases break faster-whisper's decoder)."""
    return subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], check=True, capture_output=True).stdout

def words_in_pcm(model, raw):
    segments, _ = model.transcribe(np.frombuffer(raw, np.int16).astype(np.float32) / 32768, beam_size=5, condition_on_previous_text=False)
    # a stretch it barely heard as speech is often Whisper's stock filler ("Thanks for watching!") over music or noise
    return " ".join(s.text.strip() + (" [unsure: may be noise misheard]" if s.no_speech_prob > 0.4 or s.avg_logprob < -0.8 else "")
                    for s in segments if s.no_speech_prob < 0.8).strip()

def words_in(model, f):
    return words_in_pcm(model, pcm(f))
