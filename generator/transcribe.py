# The words in audio files, for an agent that can't hear. With WHISPER_SOCKET set it asks this machine's whisper server
# (generator/whisper-server.py, the model loaded once for every pass); without it, it loads a model itself.
# Usage: python3 -E generator/transcribe.py <file>...   prints JSON { "<file>": "<what it says>" } ("" for no words)
import json, os, socket, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

files = [os.path.abspath(f) for f in sys.argv[1:]]
sock = os.environ.get("WHISPER_SOCKET")
if sock:
    c = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    c.connect(sock)
    c.sendall(json.dumps({"files": files}).encode() + b"\n")
    res = b""
    while not res.endswith(b"\n"):
        chunk = c.recv(65536)
        if not chunk: break
        res += chunk
    out = json.loads(res)
    if "error" in out: sys.exit(f"whisper server: {out['error']}")
    said = out["words"]
else:
    from whisper_words import load_model, words_in
    model = load_model()
    said = {f: words_in(model, f) for f in files}
print(json.dumps({orig: said[f] for orig, f in zip(sys.argv[1:], files)}))
