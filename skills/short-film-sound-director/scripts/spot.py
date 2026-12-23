"""Collect picture and sound evidence. Time zero is the first picture, not the first sound."""
import argparse
import csv
import json
import math
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from media import R, base_audio, new_output, picture, wav
from subtitles import HEADER as SUBTITLE_HEADER


def table(path, header, rows):
    with path.open("x", encoding="utf-8", newline="") as f:
        w = csv.writer(f, delimiter="\t", lineterminator="\n")
        w.writerow(header.split())
        w.writerows(rows)


def dump(path, obj):
    with path.open("x", encoding="utf-8") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False, allow_nan=False)
        f.write("\n")


def sheets(src, info, out, gap):
    # Keep true presentation times even for variable frame rate. Print only
    # lavfi.scene_score records to stdout, never parse filenames from logs.
    last = f"eq(n,{info['frames'] - 1})+" if info.get("frames") else ""
    vf = (
        "scale=w='2*max(1,trunc(min(192,108*dar)))':h='2*max(1,trunc(min(108,192/dar)))',"
        "setsar=1,pad=384:216:(ow-iw)/2:(oh-ih)/2,format=yuv420p,"
        "setpts=PTS-STARTPTS,settb=1/1000000,"
        f"select='{last}isnan(prev_t)+gt(floor(t/{gap}),floor(prev_t/{gap}))"
        "+gt(scene,0.29)*gte(t-prev_selected_t,0.18)',"
        "metadata=mode=print:key=lavfi.scene_score:file=-,tile=4x4"
    )
    cmd = ["ffmpeg", "-v", "error", "-xerror", "-nostdin", "-n", "-i", str(src),
           "-map", f"0:{info['video_index']}", "-an", "-vf", vf, "-fps_mode", "passthrough",
           "-q:v", "3", "sheet-%03d.jpg"]
    p = subprocess.run(cmd, cwd=out, stdout=subprocess.PIPE, check=True)
    pts = re.findall(rb"^frame:\s*(\d+)\s+pts:\s*(\d+).*?\r?\nlavfi.scene_score=([.\d]+)",
                     p.stdout, re.M)
    rows = []
    for i, (n, us, score) in enumerate(pts):
        sheet = f"sheet-{1 + i // 16:03d}.jpg"
        if i != int(n) or not (out / sheet).is_file():
            raise ValueError("Contact sheet mismatch. Check FFmpeg metadata and tile filters.")
        rows.append((f"{int(us)/1e6:.6f}", sheet, 1 + i % 16 // 4, 1 + i % 4, float(score)))
    if not rows or len(list(out.glob("sheet-*.jpg"))) != math.ceil(len(rows)/16):
        raise ValueError("Unable to map video samples to contact sheets.")
    table(out / "frames.tsv", "time_s sheet row_1based col_1based scene_score_0_to_1", rows)
    return len(rows)


def db(x):
    return 20 * math.log10(max(float(x), 1e-6))


def levels(audio, out):
    hop = R // 10
    rows, energy = [], []
    maximum = 0.
    for i in range(0, len(audio), hop):
        x = audio[i:i + hop].astype(np.float64)
        left, right = x.T
        power = (x * x).mean(axis=0)
        peak = np.abs(x).max(axis=0)
        maximum = max(maximum, peak.max())
        energy.append(power.mean())
        denom = math.sqrt(power[0] * power[1])
        corr = f"{(left * right).mean()/denom:.3f}" if denom > 1e-12 else ""
        side = (left - right) / 2
        mid = (left + right) / 2
        vals = [*np.sqrt(power), *peak, np.sqrt((mid*mid).mean()), np.sqrt((side*side).mean())]
        rows.append((f"{i/R:.3f}", f"{(i+len(x))/R:.6f}", *(f"{db(v):.2f}" for v in vals), corr))
    table(out / "levels.tsv", "start_s end_s rmsL_dBFS rmsR_dBFS peakL_dBFS peakR_dBFS "
          "midRMS_dBFS sideRMS_dBFS LR_correlation", rows)

    # Rank changes in local energy, keeping separated candidates. These are
    # review windows, not music boundaries or labels for dramatic intent.
    candidates = []
    energy = np.asarray(energy)
    for i in range(4, len(energy)-3):
        a, b = [max(-70., db(math.sqrt(y.mean()))) for y in (energy[i-4:i], energy[i:i+4])]
        if abs(b-a) >= 7 and max(a,b) > -50:
            candidates.append((i/10, a, b, b-a))
    take = []
    for item in sorted(candidates, key=lambda x: -abs(x[3])):
        if all(abs(item[0] - x[0]) >= 1 for x in take):
            take.append(item)
            if len(take) >= math.ceil(len(audio)/R/3):
                break
    table(out / "listen-here.tsv", "time_s before400ms_dBFS_floor-70 after400ms_dBFS_floor-70 delta_dB",
          ([f"{v:.2f}" for v in row] for row in sorted(take)))
    return maximum, len(take)


def listen(audio, maximum, out):
    # One gain for the whole pass. Never normalize each piece individually.
    gain = .999 / maximum if maximum > .999 else 1.
    rows = []
    size = R * 24
    for i in range(0, len(audio), size):
        name = f"listen-{1 + i//size:03d}.wav"
        x = audio[i:i+size] * gain
        wav(out / name, x)
        rows.append((name, f"{i/R:.6f}", f"{(i+len(x))/R:.6f}", i, i+len(x), f"{db(gain):.5f}"))
    table(out / "listen.tsv", "file start_s end_s start_sample end_sample_exclusive trim_dB", rows)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("picture", type=Path)
    p.add_argument("--out", type=Path, required=True, help="new directory outside this skill")
    p.add_argument("--gap", type=float, default=2., help="picture sampling interval in seconds, plus scene changes")
    p.add_argument("--audio-index", type=int, help="global input stream index")
    p.add_argument("--listen", action="store_true", help="also write 24-second stereo WAV pieces")
    p.add_argument("--no-sheets", action="store_true", help="watch the original directly, skip stills and contact sheets")
    args = p.parse_args()
    if not math.isfinite(args.gap) or args.gap < .01:
        p.error("--gap must be at least 0.01 seconds")
    src = args.picture.resolve(strict=True)
    info = picture(src, args.audio_index)
    out = new_output(args.out)
    has_sound = info["audio_index"] is not None
    dump(out / "picture.json", info)
    n = 0 if args.no_sheets else sheets(src, info, out, args.gap)
    audio = base_audio(src, info)
    maximum, changes = levels(audio, out)
    if args.listen:
        listen(audio, maximum, out)
    table(out / "spotting.tsv", "入秒 出秒 观众知情与视点 画面动作 已有声音 前景 撤掉 触发点 素材或声线 回听结论", [])
    table(out / "subtitles.tsv", SUBTITLE_HEADER, [])
    dump(out / "mix.json", dict(version=1, picture=str(src), audio_index=info["audio_index"],
                                base="keep" if has_sound else "mute", base_db=0, base_curve=[],
                                protect=[], events=[], subtitles="subtitles.tsv"))
    if not has_sound:
        print("No audio stream. Level/monitor data represent silence.")
    print(f"{n} frame samples, {changes} level changes to review. Watch and listen to the full film. {out}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(f"spot: {error}")
