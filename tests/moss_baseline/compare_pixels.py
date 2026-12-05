"""Compare MOSS-Image candidate renders against the recorded baselines.

The baseline PNG metadata changes whenever the prompt changes, so file hashes are
not the correctness criterion. This script compares decoded RGB pixels only.

Usage:
    python compare_pixels.py [--candidate-dir PATH]

Default candidate directory is tests/moss_baseline/candidates.
Exit code 0 means every case matches its baseline pixel-for-pixel.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_CANDIDATE_DIR = BASE_DIR / "candidates"


def read_rgb(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        image.load()
        return np.asarray(image.convert("RGB"), dtype=np.uint8)


def pixel_sha256(pixels: np.ndarray) -> str:
    return hashlib.sha256(pixels.tobytes()).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--candidate-dir",
        type=Path,
        default=DEFAULT_CANDIDATE_DIR,
        help="Directory containing <case>.png candidate renders.",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=BASE_DIR / "manifest.json",
        help="Baseline manifest path.",
    )
    args = parser.parse_args()

    if not args.manifest.is_file():
        print(f"manifest not found: {args.manifest}", file=sys.stderr)
        return 1
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    cases = list(manifest["runs"].keys())
    if not cases:
        print("manifest has no cases", file=sys.stderr)
        return 1

    failures = 0
    for case in cases:
        baseline_path = BASE_DIR / manifest["runs"][case]["image"]["file"]
        candidate_path = args.candidate_dir / f"{case}.png"
        if not baseline_path.is_file():
            print(f"[{case}] MISSING baseline: {baseline_path}", file=sys.stderr)
            failures += 1
            continue
        if not candidate_path.is_file():
            print(f"[{case}] MISSING candidate: {candidate_path}", file=sys.stderr)
            failures += 1
            continue

        baseline = read_rgb(baseline_path)
        candidate = read_rgb(candidate_path)
        if baseline.shape != candidate.shape:
            print(
                f"[{case}] SHAPE MISMATCH baseline={baseline.shape} candidate={candidate.shape}",
                file=sys.stderr,
            )
            failures += 1
            continue

        baseline_sha = pixel_sha256(baseline)
        candidate_sha = pixel_sha256(candidate)
        exact = baseline_sha == candidate_sha
        diff = np.abs(baseline.astype(np.int16) - candidate.astype(np.int16))
        mean_abs = float(diff.mean())
        max_abs = int(diff.max())
        different_pct = float((diff > 0).mean() * 100.0)

        print(f"[{case}] {'PASS' if exact else 'FAIL'}")
        print(f"  baseline  pixel_sha256={baseline_sha}")
        print(f"  candidate pixel_sha256={candidate_sha}")
        print(
            f"  mean_abs_diff={mean_abs:.6f} max_abs_diff={max_abs} "
            f"different_channel_values={different_pct:.4f}%"
        )
        if not exact:
            failures += 1

    if failures:
        print(f"FAILED: {failures} case(s) do not match exactly", file=sys.stderr)
        return 1
    print(f"OK: {len(cases)} case(s) match pixel-for-pixel")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
