"""Speaks walkthrough captions with Kokoro-82M. Reads JSON lines {"text", "out"} on stdin, writes each
WAV, and answers {"seconds"} per line. Run it with a Python that has kokoro installed (pagecast's venv)."""
import json
import sys

import numpy as np
import soundfile as sf
import torch
from kokoro import KPipeline

SAMPLE_RATE = 24000
VOICE = sys.argv[1] if len(sys.argv) > 1 else "af_heart"
# Windows reads pipes as cp1252, which garbles curly quotes.
sys.stdin.reconfigure(encoding="utf-8")

pipe = KPipeline(lang_code=VOICE[0], repo_id="hexgrad/Kokoro-82M", device="cuda" if torch.cuda.is_available() else "cpu")
print(json.dumps({"ready": True}), flush=True)

for line in sys.stdin:
    job = json.loads(line)
    chunks = [a.cpu().numpy() if hasattr(a, "cpu") else a for _, _, a in pipe(job["text"], voice=VOICE, speed=1.1)]
    audio = np.concatenate(chunks).astype(np.float32) if chunks else np.zeros(SAMPLE_RATE // 4, dtype=np.float32)
    sf.write(job["out"], audio, SAMPLE_RATE)
    print(json.dumps({"seconds": len(audio) / SAMPLE_RATE}), flush=True)
