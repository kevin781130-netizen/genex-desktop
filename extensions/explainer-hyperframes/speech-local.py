"""Offline Qwen3-TTS / Whisper bridge. Run in an approved local project sandbox."""
import argparse
import json
import os
from pathlib import Path
import re
import tempfile
import wave

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"


def local_path(value, kind):
    p = Path(value).expanduser()
    if not p.is_absolute():
        raise ValueError("Model paths must be absolute local paths.")
    p = p.resolve(strict=True)
    if not (p.is_dir() if kind == "dir" else p.is_file()):
        raise ValueError("Missing local model.")
    return p


def shot_dir(root, shot):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", shot) or re.fullmatch(r"con|prn|aux|nul|com[1-9]|lpt[1-9]", shot):
        raise ValueError("Invalid shot ID.")
    p = Path(root).resolve(strict=True)
    if not p.is_dir():
        raise ValueError("Project root must exist.")
    for part in ("explainer", "narration", shot):
        q = p / part
        if not q.is_dir() or q.is_symlink() or q.resolve(strict=True) != q:
            raise ValueError("Use precreated, non-linked shot directories.")
        p = q
    return p


def safe_input(folder, name):
    p = folder / name
    if not p.is_file() or p.is_symlink() or p.resolve(strict=True) != p:
        raise ValueError("Missing or unsafe input: " + name)
    return p


def new_output(folder, name):
    p = folder / name
    if p.exists() or p.is_symlink():
        raise FileExistsError(str(p))
    return p


def atomic_new(path, writer):
    fd, raw = tempfile.mkstemp(prefix=".speech-", suffix=path.suffix, dir=path.parent)
    os.close(fd)
    tmp = Path(raw)
    try:
        writer(tmp)
        if tmp.stat().st_size <= 0:
            raise ValueError("Empty output.")
        os.link(tmp, path)  # Atomic, fail if destination exists; no overwrite.
    finally:
        tmp.unlink(missing_ok=True)


def synthesize(args, folder):
    import torch
    import soundfile as sf
    from qwen_tts import Qwen3TTSModel

    script = safe_input(folder, "script.txt").read_text(encoding="utf-8").strip()
    if not script or len(script) > 5000:
        raise ValueError("Use a nonempty script of at most 5000 characters per shot.")
    output = new_output(folder, "narration.wav")
    model_path = local_path(args.model, "dir")
    if args.device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA requested but unavailable.")
    model = Qwen3TTSModel.from_pretrained(
        str(model_path), device_map=args.device,
        dtype=torch.bfloat16 if args.device == "cuda" else torch.float32,
        local_files_only=True,
    )
    wavs, sr = model.generate_custom_voice(text=script, language=args.language, speaker=args.speaker)
    if len(wavs) != 1 or sr <= 0 or len(wavs[0]) == 0:
        raise RuntimeError("No valid narration generated.")
    atomic_new(output, lambda p: sf.write(str(p), wavs[0], sr, subtype="PCM_16"))


def align(args, folder):
    import whisper

    audio = safe_input(folder, "narration.wav")
    output = new_output(folder, "whisper.json")
    with wave.open(str(audio), "rb") as wav:
        duration_ms = round(wav.getnframes() * 1000 / wav.getframerate())
    model = whisper.load_model(str(local_path(args.model, "file")), device=args.device)
    result = model.transcribe(str(audio), language=args.language, word_timestamps=True,
                              fp16=(args.device == "cuda"), task="transcribe")
    payload = {"durationMs": duration_ms, "segments": [
        {"words": [{"word": w["word"], "start": w["start"], "end": w["end"]}
                   for w in seg.get("words", [])]} for seg in result["segments"]
    ]}
    if not payload["segments"] or any(not s["words"] for s in payload["segments"]):
        raise RuntimeError("Missing word timestamps; do not generate estimated captions.")
    atomic_new(output, lambda p: p.write_text(json.dumps(payload, ensure_ascii=False, allow_nan=False), encoding="utf-8"))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("operation", choices=("synthesize", "align"))
    p.add_argument("--project", required=True)
    p.add_argument("--shot", required=True)
    p.add_argument("--model", required=True, help="Absolute path to existing model directory or Whisper checkpoint.")
    p.add_argument("--device", choices=("cpu", "cuda"), required=True)
    p.add_argument("--language", required=True)
    p.add_argument("--speaker")
    a = p.parse_args()
    if a.operation == "synthesize" and not a.speaker:
        p.error("--speaker is required for CustomVoice synthesis.")
    folder = shot_dir(a.project, a.shot)
    (synthesize if a.operation == "synthesize" else align)(a, folder)


if __name__ == "__main__":
    main()
