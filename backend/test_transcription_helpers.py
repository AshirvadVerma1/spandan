"""Tests for the pure helpers of transcription_server.py (no model needed).
Run:  python3 -m unittest backend/test_transcription_helpers.py   (or from backend/:  python3 -m unittest test_transcription_helpers)"""
import base64, struct, unittest
import numpy as np
import transcription_server as ts


def wav(samples, rate=16000, extra_chunk=False):
    pcm = np.asarray(samples, dtype=np.int16).tobytes()
    fmt = b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
    extra = b"LIST" + struct.pack("<I", 4) + b"INFO" if extra_chunk else b""
    data = b"data" + struct.pack("<I", len(pcm)) + pcm
    body = b"WAVE" + fmt + extra + data
    return b"RIFF" + struct.pack("<I", len(body)) + body


class Helpers(unittest.TestCase):
    def test_plain_wav(self):
        pcm, rate = ts.split_wav(wav([1, 2, 3]))
        self.assertEqual(rate, 16000); self.assertEqual(len(pcm), 6)

    def test_wav_with_extra_chunk_is_not_cut_at_44_bytes(self):
        pcm, rate = ts.split_wav(wav([10, 20, 30, 40], extra_chunk=True))
        self.assertEqual(np.frombuffer(pcm, dtype=np.int16).tolist(), [10, 20, 30, 40])

    def test_raw_pcm_passes_through(self):
        raw = np.array([5, 6], dtype=np.int16).tobytes()
        self.assertEqual(ts.split_wav(raw), (raw, None))

    def test_resample_changes_length_and_keeps_16k(self):
        a = np.zeros(48000, dtype=np.float32)
        self.assertEqual(len(ts.resample(a, 48000)), 16000)
        self.assertIs(ts.resample(a, 16000), a)

    def test_prepare_audio_resamples_a_44k_wav(self):
        audio = ts.prepare_audio(base64.b64encode(wav([1000] * 44100, rate=44100)).decode())
        self.assertAlmostEqual(len(audio) / 16000, 1.0, places=2)
        self.assertTrue(-1.0 <= audio.min() <= audio.max() <= 1.0)

    def test_bad_input_gives_readable_errors(self):
        with self.assertRaises(ValueError): ts.prepare_audio(base64.b64encode(b"").decode())
        with self.assertRaises(ValueError): ts.prepare_audio(base64.b64encode(wav([])).decode())

    def test_too_long_is_refused(self):
        old = ts.MAX_SECONDS; ts.MAX_SECONDS = 1
        try:
            with self.assertRaises(ValueError): ts.prepare_audio(base64.b64encode(wav([1] * 32000)).decode())
        finally: ts.MAX_SECONDS = old

    def test_silence_never_reaches_the_model(self):
        class Boom:
            def transcribe(self, *a, **k): raise AssertionError("model must not be called for silence")
        ts.model = Boom()
        r = ts.transcribe_audio(base64.b64encode(wav([0] * 16000)).decode())
        self.assertEqual(r["text"], ""); self.assertTrue(r["silence"])

    def test_transcribe_uses_auto_language_vad_and_filters_non_speech(self):
        class Seg:
            def __init__(s, t, nsp): s.text, s.start, s.end, s.no_speech_prob = t, 0.0, 1.0, nsp
        class Info: language, language_probability = "hi", 0.97
        seen = {}
        class Fake:
            def transcribe(self, audio, **kw): seen.update(kw); return iter([Seg(" नमस्ते क्लास ", 0.1), Seg(" Thanks for watching ", 0.95)]), Info()
        ts.model = Fake()
        tone = (np.sin(np.linspace(0, 400, 16000)) * 8000).astype(np.int16)
        r = ts.transcribe_audio(base64.b64encode(wav(tone)).decode())
        self.assertEqual(r["text"], "नमस्ते क्लास"); self.assertEqual(r["language"], "hi")
        self.assertIsNone(seen["language"]); self.assertTrue(seen["vad_filter"]); self.assertFalse(seen["condition_on_previous_text"])

    def test_a_request_can_force_a_language(self):
        seen = {}
        class Info: language, language_probability = "en", 1.0
        class Fake:
            def transcribe(self, audio, **kw): seen.update(kw); return iter([]), Info()
        ts.model = Fake()
        tone = (np.sin(np.linspace(0, 400, 16000)) * 8000).astype(np.int16)
        ts.transcribe_audio(base64.b64encode(wav(tone)).decode(), language="en")
        self.assertEqual(seen["language"], "en")

    def test_errors_are_returned_not_raised(self):
        ts.model = None
        self.assertIn("error", ts.transcribe_audio("abcd"))


if __name__ == "__main__":
    unittest.main()
