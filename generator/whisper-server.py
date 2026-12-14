# One Whisper model kept loaded for every sound pass on this machine: generator/transcribe.py sends it files over a unix
# socket and it answers them one at a time, so ten passes at once share one model instead of each loading their own.
# Usage: python3 -E generator/whisper-server.py <socket>   (WHISPER_MODEL, WHISPER_DEVICE: cuda or cpu)
import json, os, socket, sys
from whisper_words import load_model, words_in

path = sys.argv[1]
model = load_model()
if os.path.exists(path): os.remove(path)
srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(path)
srv.listen(64)
print(f"whisper listening on {path}", flush=True)
while True:
    conn, _ = srv.accept()
    with conn:
        req = b""
        while not req.endswith(b"\n"):
            chunk = conn.recv(65536)
            if not chunk: break
            req += chunk
        try:
            out = {"words": {f: words_in(model, f) for f in json.loads(req)["files"]}}
        except Exception as e:
            out = {"error": f"{type(e).__name__}: {e}"}
            print("error:", out["error"], flush=True)
        conn.sendall(json.dumps(out).encode() + b"\n")
