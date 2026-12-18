#!/usr/bin/env python3
"""
Faster Whisper Transcription Server
Runs as a SEPARATE process from the Node API so heavy speech-to-text inference
never blocks the Node event loop. The Node backend proxies /api/transcription/*
requests here. Loads the model once at startup.

Scalability notes:
- ThreadingHTTPServer accepts concurrent connections (requests are not dropped
  while one is in flight).
- A single WhisperModel instance is not safe for concurrent transcribe() calls,
  so a lock serializes the actual inference. To scale further, run multiple
  instances of this server (different PORT) behind the Node proxy / a balancer.
"""

import os
import sys
import base64
import json
import threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

# Configuration (env-overridable)
HOST = os.environ.get("TRANSCRIPTION_HOST", "127.0.0.1")
PORT = int(os.environ.get("TRANSCRIPTION_PORT", "3003"))
# CPU, int8. TRANSCRIPTION_MODEL: tiny | base | small (default) | medium. Bigger = more accurate but slower.
MODEL_ENV = os.environ.get("TRANSCRIPTION_MODEL", "").strip()
COMPUTE_ENV = os.environ.get("TRANSCRIPTION_COMPUTE", "").strip()
MODEL_SIZE = MODEL_ENV or "small"   # replaced by the real choice in load_model()
COMPUTE_TYPE = COMPUTE_ENV or "int8"
# Language: "auto" (default) detects it, so Hindi / Hinglish / English lectures all work. Force one with
# e.g. TRANSCRIPTION_LANGUAGE=en or hi. (It used to be fixed to English, which garbled everything else.)
LANGUAGE = os.environ.get("TRANSCRIPTION_LANGUAGE", "auto").strip().lower()
LANGUAGE = None if LANGUAGE in ("", "auto") else LANGUAGE
BEAM_SIZE = int(os.environ.get("TRANSCRIPTION_BEAM", "2"))  # 1 = fast enough for LIVE on a CPU; 5 = slower, slightly more accurate
USE_VAD = os.environ.get("TRANSCRIPTION_VAD", "1") not in ("0", "false", "off")  # skip silence: no invented sentences
# Default prompt makes Whisper write Hindi in ENGLISH letters (Hinglish) instead of Devanagari, and keeps English
# words in English. Override with TRANSCRIPTION_PROMPT (e.g. subject words, names), or set it to " " to turn off.
INITIAL_PROMPT = (os.environ.get("TRANSCRIPTION_PROMPT") or "Aaj hum newspaper ka analysis karenge. Yeh topic UPSC ke liye bahut important hai, so please notice the key points.").strip() or None
MAX_SECONDS = int(os.environ.get("TRANSCRIPTION_MAX_SECONDS", "900"))
TARGET_RATE = 16000
SILENCE_RMS = 0.002  # quieter than this is treated as silence and not sent to the model

# Model instance + lock (WhisperModel.transcribe is not concurrency-safe)
model = None
model_lock = threading.Lock()


def load_model():
    """Load the model, then run a throw-away pass: the one-time set-up cost is paid now, not by the first real
    request (the delay a live speaker would notice)."""
    global model, MODEL_SIZE, COMPUTE_TYPE
    from faster_whisper import WhisperModel  # imported here so the helpers below work without the model installed
    name, compute = MODEL_ENV or "small", COMPUTE_ENV or "int8"
    print(f"Loading Faster Whisper model '{name}' (cpu/{compute})...")
    sys.stdout.flush()
    m = WhisperModel(
        name,
        device="cpu",
        compute_type=compute,
        cpu_threads=int(os.environ.get("TRANSCRIPTION_THREADS", "0")) or (os.cpu_count() or 4),  # use every core
        download_root=os.path.expanduser("~/.cache/huggingface/hub"),
    )
    import numpy as np
    noise = (np.random.default_rng(0).standard_normal(TARGET_RATE * 2) * 0.01).astype("float32")
    list(m.transcribe(noise, beam_size=1, language=LANGUAGE or "en", vad_filter=False)[0])
    model, MODEL_SIZE, COMPUTE_TYPE = m, name, compute
    print(f"Faster Whisper model '{name}' loaded successfully and warmed up.")
    sys.stdout.flush()


def split_wav(audio_bytes: bytes):
    """Return (pcm_bytes, sample_rate or None). Reads the WAV chunks properly (a header with extra chunks
    such as LIST is not always 44 bytes); anything that is not a WAV is treated as raw 16-bit PCM."""
    if len(audio_bytes) >= 12 and audio_bytes[0:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE":
        rate, pos = None, 12
        while pos + 8 <= len(audio_bytes):
            cid = audio_bytes[pos:pos + 4]
            size = int.from_bytes(audio_bytes[pos + 4:pos + 8], "little")
            body = pos + 8
            if cid == b"fmt " and size >= 16:
                rate = int.from_bytes(audio_bytes[body + 4:body + 8], "little")
            elif cid == b"data":
                end = len(audio_bytes) if size == 0 or body + size > len(audio_bytes) else body + size
                return audio_bytes[body:end], rate
            pos = body + size + (size & 1)
        return audio_bytes[44:], rate  # damaged header: fall back to the classic layout
    return audio_bytes, None


def resample(audio, src_rate: int, dst_rate: int = TARGET_RATE):
    """Linear resampling (Whisper needs 16 kHz). No-op when the rate already matches."""
    import numpy as np
    if not src_rate or src_rate == dst_rate or len(audio) == 0:
        return audio
    n_out = int(round(len(audio) * dst_rate / src_rate))
    return np.interp(np.linspace(0, len(audio) - 1, n_out), np.arange(len(audio)), audio).astype(np.float32)


def prepare_audio(audio_base64: str, sample_rate=None):
    """base64 WAV / raw PCM -> float32 mono at 16 kHz. Raises ValueError with a readable message."""
    import numpy as np
    try:
        raw = base64.b64decode(audio_base64, validate=False)
    except Exception:
        raise ValueError("Audio is not valid base64")
    pcm, header_rate = split_wav(raw)
    if len(pcm) < 2:
        raise ValueError("Audio is empty")
    pcm = pcm[: len(pcm) - (len(pcm) % 2)]  # whole 16-bit samples only
    audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    audio = resample(audio, header_rate or sample_rate or TARGET_RATE)
    if len(audio) / TARGET_RATE > MAX_SECONDS:
        raise ValueError(f"Audio is longer than {MAX_SECONDS} seconds; send shorter chunks")
    return audio


def transcribe_audio(audio_base64: str, sample_rate: int = TARGET_RATE, language=None, context="", fast=False) -> dict:
    """Transcribe base64-encoded 16-bit PCM audio (WAV or raw). Returns {text, segments, language...}
    or {"error": message}."""
    if model is None:
        return {"error": load_error or "Model is still loading (first start downloads it), please wait a moment"}
    try:
        import numpy as np
        audio = prepare_audio(audio_base64, sample_rate)
        if float(np.sqrt(np.mean(np.square(audio)))) < SILENCE_RMS:
            return {"text": "", "segments": [], "language": language or LANGUAGE or "unknown", "language_probability": 0.0, "silence": True}

        lang = (language or "").strip().lower() or LANGUAGE
        if lang == "auto":
            lang = None
        # Serialize the actual inference (single model instance).
        with model_lock:
            segments, info = model.transcribe(
                audio,
                language=lang,
                beam_size=1 if fast else BEAM_SIZE,
                vad_filter=USE_VAD,
                vad_parameters={"min_silence_duration_ms": 500},
                condition_on_previous_text=False,  # stops one wrong sentence from repeating for minutes
                # the last words already said: keeps names/terms/spelling consistent from one short window to the next
                initial_prompt=((INITIAL_PROMPT + " ") if INITIAL_PROMPT else "") + (context or "").strip()[-200:] or None,
                no_speech_threshold=0.6,
            )
            # segments is a generator; materialize inside the lock.
            parts, segment_list = [], []
            for segment in segments:
                if getattr(segment, "no_speech_prob", 0.0) > 0.8:
                    continue  # the model itself says this is not speech
                text = segment.text.strip()
                if not text:
                    continue
                parts.append(text)
                segment_list.append({"text": text, "start": segment.start, "end": segment.end})

        return {
            "text": " ".join(parts).strip(),
            "segments": segment_list,
            "language": info.language,
            "language_probability": info.language_probability,
        }

    except ValueError as e:
        return {"error": str(e), "bad_request": True}
    except Exception as e:
        print(f"Transcription error: {e}", file=sys.stderr)
        return {"error": f"Transcription failed: {e}"}


class TranscriptionHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # suppress default per-request logging

    def _json(self, status, payload):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(payload).encode())

    def do_GET(self):
        if self.path == "/health":
            self._json(200, {"status": "ok", "model": MODEL_SIZE, "loaded": model is not None, "error": load_error, "language": LANGUAGE or "auto", "vad": USE_VAD})
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        if self.path != "/transcribe":
            self.send_response(404)
            self.end_headers()
            return
        try:
            content_length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(content_length)
            data = json.loads(body.decode("utf-8"))
            audio = data.get("audio", "")
            sample_rate = data.get("sampleRate", 16000)
            if not audio:
                self._json(400, {"error": "No audio provided"})
                return
            result = transcribe_audio(audio, sample_rate, data.get("language"), data.get("context", ""), bool(data.get("fast")))
            print(f"[TRANSCRIBE] bytes={len(audio)} text='{result.get('text', '')[:50]}' "
                  f"lang={result.get('language', '?')}" + (f" error={result['error']}" if 'error' in result else ""))
            sys.stdout.flush()
            # a failure must not look like success (it used to be HTTP 200 with an "error" field)
            status = 200 if "error" not in result else (400 if result.get("bad_request") else 500)
            self._json(status, result)
        except Exception as e:
            print(f"Request error: {e}", file=sys.stderr)
            self._json(500, {"error": str(e)})


load_error = None


def _load_in_background():
    """Load the model AFTER the port is open. Before, the port stayed closed during the (first-run) model
    download, so the backend saw "service unavailable" for minutes. Now /health answers at once with
    loaded:false and /transcribe says 'loading' until the model is ready."""
    global load_error
    try:
        load_model()
    except Exception as e:  # keep the server alive so /health can explain what went wrong
        load_error = str(e)
        print(f"[ERROR] Could not load the Whisper model '{MODEL_SIZE}': {e}", file=sys.stderr)
        print("        Check the internet connection (the model downloads once), or try TRANSCRIPTION_MODEL=base", file=sys.stderr)
        sys.stderr.flush()


def run_server():
    server = ThreadingHTTPServer((HOST, PORT), TranscriptionHandler)
    threading.Thread(target=_load_in_background, daemon=True).start()
    print(f"Transcription server running on http://{HOST}:{PORT}")
    print(f"  POST http://{HOST}:{PORT}/transcribe")
    print(f"  GET  http://{HOST}:{PORT}/health")
    sys.stdout.flush()
    server.serve_forever()


if __name__ == "__main__":
    run_server()
