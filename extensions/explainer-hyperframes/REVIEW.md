# Explainer independent review

This plugin does not implement a publishing operation or a trusted Vera transport. Its production ledger contains producer-reported evidence only. Vera remains a separate application; do not copy proprietary Vera source into this repository.

1. In a completed production run call `explainer-hyperframes__production` with command `review-packet` and the run ID. Save the returned JSON outside the producer workspace as a review packet. Independently compare its plan to the user-approved saved plan and snapshot all referenced artifacts into a read-only review workspace. Stop the producer before review.
2. Run a trusted copy of `verify-media.py` from a separate checkout, with the local review project and absolute executable paths. For example:

    python verify-media.py --project /path/to/review-project --packet /path/to/review-packet.json --ffprobe /usr/bin/ffprobe --ffmpeg /usr/bin/ffmpeg

   Windows uses the equivalent absolute paths to python, ffprobe.exe and ffmpeg.exe. Python 3.10+ is supported by the hashing fallback. Exit 0 is a mechanical pass only; exit 1 is blocked. Re-run if any artifact changes. Do not rely on a producer-written report.
3. In Vera's independent read-only review workflow, inspect each factual claim against primary sources, actual rendered shots and final video, captions/placement, spoken narration, timing and rights. The producer must not be able to modify the verifier, snapshot or review result. Record the run ID, revision and final SHA-256. A duration match does not establish semantic audiovisual sync.
4. Human approval remains required before a separate publishing workflow may consume that exact reviewed artifact. This plugin deliberately returns publishAllowed=false for every result; OneBridge must implement its own trusted approval gate before automatic publication.

The verifier checks all declared artifact hashes/sizes, exact shot and final frame counts, video/audio codecs and dimensions, stream duration and start offsets, full decode and black intervals >=0.5 s, SRT sequencing/timing and normalized caption text. It does not authenticate the producer ledger, validate source claims, inspect Whisper correctness, detect every visual defect, prove narration is actually in the final soundtrack, or enforce read-only OS isolation itself. Intentional black shots require review. The selected ffmpeg binaries must be trusted; run on an isolated read-only snapshot.
