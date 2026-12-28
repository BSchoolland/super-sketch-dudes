# One Whisper model for every sound pass on this machine: generator/transcribe.py sends it files over a unix socket. The
# model is loaded (on the GPU, WHISPER_DEVICE=cuda) for the first request and dropped after WHISPER_IDLE seconds without one.
# WHISPER_REMOTES (comma-separated unix sockets, e.g. an ssh tunnel to another machine's whisper-server.py) share the
# queue: whichever is free takes the next request. A remote that can't be reached puts its request back and rests a minute;
# so does this machine's own model, for five, when it won't load (no remotes: the request fails instead).
# Answers are kept by audio content, and a request whose asker has hung up is skipped.
# Requests: {"files": [paths]}\n, or between servers {"pcm": [byte counts]}\n then the 16 kHz mono s16le audio.
# Usage: python3 -E generator/whisper-server.py <socket>   (WHISPER_MODEL, WHISPER_DEVICE, WHISPER_IDLE, WHISPER_REMOTES)
import gc, hashlib, json, os, queue, select, socket, sys, threading, time
from collections import OrderedDict
from whisper_words import load_model, pcm, words_in_pcm

path = sys.argv[1]
IDLE = float(os.environ.get("WHISPER_IDLE", "120"))
REMOTES = [r for r in os.environ.get("WHISPER_REMOTES", "").split(",") if r]
CACHE_MAX = 20000
REMOTE_REST = 60
LOCAL_REST = 300
cache = OrderedDict()
lock = threading.Lock()
todo = queue.Queue()

def say(line): print(line, flush=True)

def recv_line(conn):
    buf = b""
    while not buf.endswith(b"\n"):
        chunk = conn.recv(1)
        if not chunk: raise ConnectionError("hung up mid-request")
        buf += chunk
    return json.loads(buf)

def recv_exact(conn, n):
    out = bytearray()
    while len(out) < n:
        chunk = conn.recv(min(1 << 20, n - len(out)))
        if not chunk: raise ConnectionError("hung up mid-audio")
        out += chunk
    return bytes(out)

def hung_up(conn):
    # the asker only reads once it has sent its request: anything readable now is its end of the stream
    return bool(select.select([conn], [], [], 0)[0]) and conn.recv(1, socket.MSG_PEEK) == b""

def answer(conn, out):
    try:
        conn.sendall(json.dumps(out).encode() + b"\n")
    except (BrokenPipeError, ConnectionResetError):
        say("client hung up before its answer (its command was cut short)")
    conn.close()

def gone(req):
    if not hung_up(req.conn): return False
    say("skipped a request whose asker had hung up")
    req.conn.close()
    return True

class Request:
    def __init__(self, conn, names, clips):
        self.conn, self.names, self.clips = conn, names, clips
        self.keys = [hashlib.sha1(c).hexdigest() for c in clips]

    def cached(self):
        with lock:
            if not all(k in cache for k in self.keys): return None
            for k in self.keys: cache.move_to_end(k)
            return [cache[k] for k in self.keys]

    def keep(self, words):
        with lock:
            for k, w in zip(self.keys, words):
                cache[k] = w
                if len(cache) > CACHE_MAX: cache.popitem(last=False)

    def reply(self, words):
        answer(self.conn, {"words": dict(zip(self.names, words))} if self.names is not None else {"words": words})

def local_backend():
    model, last = None, time.time()
    while True:
        try:
            req = todo.get(timeout=10)
        except queue.Empty:
            if model is not None and time.time() - last > IDLE:
                model = None
                gc.collect()
                say("idle: model dropped")
            continue
        if gone(req): continue
        if model is None:
            t = time.time()
            try:
                model = load_model()
            except Exception as e:
                if not REMOTES:
                    say(f"error: {type(e).__name__}: {e}")
                    answer(req.conn, {"error": f"{type(e).__name__}: {e}"})
                    continue
                # e.g. the GPU is lent to the Windows VM: leave the queue to the remotes instead of failing requests
                say(f"model won't load, leaving the queue to the remotes for {LOCAL_REST}s: {type(e).__name__}: {e}")
                todo.put(req)
                time.sleep(LOCAL_REST)
                continue
            say(f"model loaded in {time.time() - t:.1f}s")
        try:
            words = [words_in_pcm(model, c) for c in req.clips]
            req.keep(words)
            req.reply(words)
        except Exception as e:
            say(f"error: {type(e).__name__}: {e}")
            answer(req.conn, {"error": f"{type(e).__name__}: {e}"})
        last = time.time()

def remote_backend(sock_path):
    while True:
        req = todo.get()
        if gone(req): continue
        try:
            c = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            c.connect(sock_path)
            c.sendall(json.dumps({"pcm": [len(x) for x in req.clips]}).encode() + b"\n" + b"".join(req.clips))
            out = recv_line(c)
            c.close()
        except OSError as e:
            say(f"REMOTE {sock_path} unreachable, resting {REMOTE_REST}s: {type(e).__name__}: {e}")
            todo.put(req)
            time.sleep(REMOTE_REST)
            continue
        if "error" in out:
            say(f"error (remote {sock_path}): {out['error']}")
            answer(req.conn, out)
            continue
        req.keep(out["words"])
        req.reply(out["words"])

def take(conn):
    try:
        head = recv_line(conn)
        if "files" in head:
            names, clips = head["files"], [pcm(f) for f in head["files"]]
        else:
            names, clips = None, [recv_exact(conn, n) for n in head["pcm"]]
    except Exception as e:
        say(f"error: {type(e).__name__}: {e}")
        answer(conn, {"error": f"{type(e).__name__}: {e}"})
        return
    req = Request(conn, names, clips)
    if gone(req): return
    words = req.cached()
    if words is not None: req.reply(words)
    else: todo.put(req)

threading.Thread(target=local_backend, daemon=True).start()
for r in REMOTES: threading.Thread(target=remote_backend, args=(r,), daemon=True).start()
if os.path.exists(path): os.remove(path)
srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(path)
srv.listen(64)
say(f"whisper listening on {path}" + (f", sharing with {', '.join(REMOTES)}" if REMOTES else ""))
while True:
    conn, _ = srv.accept()
    threading.Thread(target=take, args=(conn,), daemon=True).start()
