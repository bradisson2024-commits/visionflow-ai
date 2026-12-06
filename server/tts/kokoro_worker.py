"""Worker persistente de Kokoro TTS (Kokoro-82M, ONNX en CPU).

Protocolo: una petición JSON por línea en stdin, una respuesta JSON por línea en stdout.
  {"id": "...", "text": "...", "voice": "ef_dora", "speed": 1.0, "lang": "es", "out": "/ruta.wav"}
  -> {"id": "...", "ok": true, "samples": 123, "sr": 24000, "ms": 812}
El modelo se carga una sola vez y queda en memoria.
"""
import json, os, sys, time

import numpy as np
import onnxruntime as ort
import soundfile as sf
from kokoro_onnx import Kokoro

model_path, voices_path = sys.argv[1], sys.argv[2]
threads = int(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] != '0' else (os.cpu_count() or 4)

so = ort.SessionOptions()
so.intra_op_num_threads = threads
so.inter_op_num_threads = 1
so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
t0 = time.time()
sess = ort.InferenceSession(model_path, so, providers=["CPUExecutionProvider"])
kokoro = Kokoro.from_session(sess, voices_path)
kokoro.create("Hola.", voice=kokoro.get_voices()[0], lang="es")  # calentamiento
out = sys.stdout
out.write(json.dumps({"ready": True, "voices": kokoro.get_voices(), "threads": threads,
                      "load_ms": int((time.time() - t0) * 1000)}) + "\n")
out.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = {}
    try:
        req = json.loads(line)
        t = time.time()
        samples, sr = kokoro.create(req["text"], voice=req["voice"], speed=float(req.get("speed", 1.0)),
                                    lang=req.get("lang", "es"))
        samples = np.clip(samples, -1.0, 1.0)
        sf.write(req["out"], samples, sr, subtype="PCM_16")
        out.write(json.dumps({"id": req["id"], "ok": True, "samples": int(len(samples)), "sr": int(sr),
                              "ms": int((time.time() - t) * 1000)}) + "\n")
    except Exception as e:  # noqa: BLE001
        out.write(json.dumps({"id": req.get("id"), "ok": False, "error": str(e)}) + "\n")
    out.flush()
