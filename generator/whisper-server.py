# One Whisper model for every sound pass on this machine: generator/transcribe.py sends it files over a unix socket and
# it answers them one at a time, so ten passes at once share one model instead of each loading their own. The model is
# loaded (on the GPU, WHISPER_DEVICE=cuda) for the first request and dropped after WHISPER_IDLE seconds without one.
# Answers are kept by file content, and a request whose asker has hung up is skipped.
# Usage: python3 -E generator/whisper-server.py <socket>   (WHISPER_MODEL, WHISPER_DEVICE, WHISPER_IDLE)
import gc, hashlib, json, os, select, socket, sys, time
from collections import OrderedDict
from whisper_words import load_model, words_in

path = sys.argv[1]
IDLE = float(os.environ.get("WHISPER_IDLE", "120"))
CACHE_MAX = 20000
model = None
last = 0.0
cache = OrderedDict()

def hung_up(conn):
    # the asker only reads once it has sent its request: anything readable now is its end of the stream
    return bool(select.select([conn], [], [], 0)[0]) and conn.recv(1, socket.MSG_PEEK) == b""

def words_of(f):
    global model
    with open(f, "rb") as fh: key = hashlib.sha1(fh.read()).hexdigest()
    if key in cache:
        cache.move_to_end(key)
        return cache[key]
    if model is None:
        t = time.time()
        model = load_model()
        print(f"model loaded in {time.time() - t:.1f}s", flush=True)
    cache[key] = words_in(model, f)
    if len(cache) > CACHE_MAX: cache.popitem(last=False)
    return cache[key]

if os.path.exists(path): os.remove(path)
srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(path)
srv.listen(64)
srv.settimeout(10)
print(f"whisper listening on {path}", flush=True)
while True:
    try:
        conn, _ = srv.accept()
    except socket.timeout:
        if model is not None and time.time() - last > IDLE:
            model = None
            gc.collect()
            print("idle: model dropped", flush=True)
        continue
    with conn:
        conn.settimeout(None)
        req = b""
        while not req.endswith(b"\n"):
            chunk = conn.recv(65536)
            if not chunk: break
            req += chunk
        if hung_up(conn):
            print("skipped a request whose asker had hung up", flush=True)
            continue
        try:
            out = {"words": {f: words_of(f) for f in json.loads(req)["files"]}}
        except Exception as e:
            out = {"error": f"{type(e).__name__}: {e}"}
            print("error:", out["error"], flush=True)
        last = time.time()
        try:
            conn.sendall(json.dumps(out).encode() + b"\n")
        except (BrokenPipeError, ConnectionResetError):
            print("client hung up before its answer (its command was cut short)", flush=True)
