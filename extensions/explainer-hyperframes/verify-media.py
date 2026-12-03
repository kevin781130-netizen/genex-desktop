"""Independent, read-only explainer media gate. No publish authority."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import unicodedata
from fractions import Fraction


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def slug(value):
    return isinstance(value, str) and re.fullmatch(r"[a-z][a-z0-9-]{0,47}", value) and not re.fullmatch(r"con|prn|aux|nul|com[1-9]|lpt[1-9]", value)


def safe_file(root, relative):
    require(isinstance(relative, str) and re.fullmatch(r"[a-zA-Z0-9._/-]+", relative), "Unsafe path")
    parts = relative.split("/")
    require(all(x not in ("", ".", "..") for x in parts), "Unsafe path component")
    p = root
    for part in parts:
        p = p / part
        require(not p.is_symlink(), "Symlink refused: " + relative)
    require(p.is_file() and p.resolve(strict=True) == p, "Missing/unsafe artifact: " + relative)
    return p


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else stream_digest(stream)


def stream_digest(stream):
    h = hashlib.sha256()
    for block in iter(lambda: stream.read(1048576), b""):
        h.update(block)
    return h.hexdigest()


def command(argv, timeout=1800):
    result = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, check=False)
    require(result.returncode == 0, "Media command failed: " + result.stderr[-1000:])
    return result


def probe_video(path, ffprobe, ffmpeg, fps, frames, width, height):
    data = json.loads(command([ffprobe, "-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", str(path)]).stdout)
    videos = [s for s in data["streams"] if s["codec_type"] == "video"]
    audios = [s for s in data["streams"] if s["codec_type"] == "audio"]
    require(len(videos) == len(audios) == 1, "Expected one video and audio stream")
    v, a = videos[0], audios[0]
    require(v["codec_name"] == "h264" and v["pix_fmt"] == "yuv420p" and (v["width"], v["height"]) == (width, height), "Video format mismatch")
    require(Fraction(v["avg_frame_rate"]) == fps and int(v["nb_read_frames"]) == frames, "FPS/frame-count mismatch")
    require(a["codec_name"] == "aac" and int(a["sample_rate"]) == 48000 and a["channels"] == 2, "Audio format mismatch")
    expected = frames / fps
    tolerance = 1 / fps + 0.001
    vd, ad = float(v["duration"]), float(a["duration"])
    require(all(math.isfinite(x) for x in (vd, ad)) and max(abs(vd - expected), abs(ad - expected), abs(vd - ad)) <= tolerance, "Duration mismatch")
    require(max(abs(float(v.get("start_time", 0))), abs(float(a.get("start_time", 0)))) <= tolerance, "Stream start offset")
    result = command([ffmpeg, "-nostdin", "-hide_banner", "-v", "info", "-xerror", "-i", str(path), "-map", "0:v:0", "-map", "0:a:0", "-vf", "blackdetect=d=0.5:pix_th=0.10:pic_th=0.98", "-f", "null", "-"])
    require("black_start:" not in result.stderr, "Black interval >=0.5 seconds; review required")
    return {"frames": frames, "fps": fps, "videoSeconds": vd, "audioSeconds": ad}


def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).lower() if not c.isspace() and unicodedata.category(c)[0] not in "PZ")


def timestamp(value):
    match = re.fullmatch(r"(\d{2}):([0-5]\d):([0-5]\d),(\d{3})", value)
    require(match, "Invalid SRT timestamp")
    h, m, s, ms = map(int, match.groups())
    return ((h * 60 + m) * 60 + s) * 1000 + ms


def check_captions(path, narration, duration_ms):
    blocks = re.split(r"\n\s*\n", path.read_text(encoding="utf-8-sig").strip())
    texts, previous = [], 0
    for i, block in enumerate(blocks, 1):
        lines = block.splitlines()
        require(len(lines) >= 3 and lines[0] == str(i), "Invalid SRT cue sequence")
        times = lines[1].split(" --> ")
        require(len(times) == 2, "Invalid SRT time range")
        start, end = map(timestamp, times)
        require(previous <= start < end <= duration_ms, "SRT overlap/out-of-range")
        previous = end
        texts.append(" ".join(lines[2:]))
    require(normalize(" ".join(texts)) == normalize(narration) and normalize(narration), "Caption/script mismatch")
    return len(blocks)


def verify(root, packet, ffprobe, ffmpeg):
    require(packet.get("version") == 1 and packet.get("state") == "awaiting-independent-review", "Invalid review packet")
    p = packet["plan"]
    require(p.get("type") == "explainer" and p["aspect"] in ("16:9", "9:16") and p["fps"] in (24, 25, 30, 60), "Invalid plan")
    fps = p["fps"]
    shots = p["shots"]
    require(isinstance(shots, list) and 0 < len(shots) <= 200, "Invalid shots")
    require(all(slug(s["id"]) and s["id"] != "final" and type(s["frames"]) is int and 0 < s["frames"] <= 600 * fps for s in shots), "Invalid shot")
    require(len({s["id"] for s in shots}) == len(shots) and sum(s["frames"] for s in shots) <= 3600 * fps, "Invalid shot timeline")
    expected = {"explainer/evidence/research.json", "explainer/evidence/script.json", "explainer/production/final.mp4", "explainer/evidence/final-probe.json"}
    for s in shots:
        base = "explainer/narration/" + s["id"] + "/"
        expected.update(base + name for name in ("narration.wav", "whisper.json", "captions.srt"))
        expected.add("explainer/production/" + s["id"] + ".mp4")
    artifacts = packet["artifacts"]
    require(isinstance(artifacts, list) and len(artifacts) == len(expected) and {a["path"] for a in artifacts} == expected, "Missing/duplicate/extra artifact")
    files = {}
    for a in artifacts:
        path = safe_file(root, a["path"])
        require(type(a["bytes"]) is int and a["bytes"] > 0 and path.stat().st_size == a["bytes"] and digest(path) == a["sha256"], "Artifact digest/size mismatch: " + a["path"])
        files[a["path"]] = path
    width, height = (1920, 1080) if p["aspect"] == "16:9" else (1080, 1920)
    reports = []
    for s in shots:
        base = "explainer/narration/" + s["id"] + "/"
        import wave
        with wave.open(str(files[base + "narration.wav"]), "rb") as wav:
            duration_ms = round(wav.getnframes() * 1000 / wav.getframerate())
        require(0 < duration_ms <= math.ceil(s["frames"] * 1000 / fps), "Narration exceeds shot")
        cues = check_captions(files[base + "captions.srt"], s["narration"], duration_ms)
        media = probe_video(files["explainer/production/" + s["id"] + ".mp4"], ffprobe, ffmpeg, fps, s["frames"], width, height)
        reports.append({"shot": s["id"], "cues": cues, **media})
    final = probe_video(files["explainer/production/final.mp4"], ffprobe, ffmpeg, fps, sum(s["frames"] for s in shots), width, height)
    for a in artifacts:
        require(digest(safe_file(root, a["path"])) == a["sha256"], "Artifact changed during review")
    return {"status": "mechanical-pass", "runId": packet["runId"], "revision": packet["revision"], "finalSha256": digest(files["explainer/production/final.mp4"]), "shots": reports, "final": final, "publishAllowed": False, "pending": ["Independent Vera fact/source review", "Visual quality and caption placement", "Actual narration and semantic audiovisual synchronization", "Human publishing approval"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--packet", required=True)
    parser.add_argument("--ffprobe", required=True)
    parser.add_argument("--ffmpeg", required=True)
    a = parser.parse_args()
    try:
        root = Path(a.project).resolve(strict=True)
        packet_path = Path(a.packet).resolve(strict=True)
        require(root.is_dir() and packet_path.stat().st_size <= 4 * 1024 * 1024, "Invalid project or packet size")
        binaries = [Path(x).resolve(strict=True) for x in (a.ffprobe, a.ffmpeg)]
        require(all(Path(x).is_absolute() and p.is_file() and root not in p.parents for x, p in zip((a.ffprobe, a.ffmpeg), binaries)), "Use trusted absolute executable paths outside project")
        result = verify(root, json.loads(packet_path.read_text(encoding="utf-8")), *(str(p) for p in binaries))
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
        return 0
    except Exception as exc:
        print(json.dumps({"status": "blocked", "publishAllowed": False, "reason": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
