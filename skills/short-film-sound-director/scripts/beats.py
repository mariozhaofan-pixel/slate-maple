"""Rank measured downbeat pairs for two picture marks. No file writes."""
import argparse
import bisect
import json
import math
from pathlib import Path
import sys


def read(path):
    obj = json.loads(Path(path).read_text("utf-8-sig"))
    if isinstance(obj, dict) and "content" in obj:
        obj = json.loads(obj["content"][0]["text"])
    if not isinstance(obj, dict):
        raise ValueError("应提供分析 JSON 对象或 MCP content[0].text")
    return obj


def number(x):
    if isinstance(x, bool) or not math.isfinite(float(x)) or float(x) < 0:
        raise ValueError("时间和倍率变化上限必须是非负有限数")
    return float(x)


def interval(s):
    a, b = map(number, s.split(":"))
    if a >= b:
        raise ValueError("区间结束必须晚于开始")
    return a, b


def merge(spans):
    result = []
    for a, b in sorted(spans):
        if b <= a:
            raise ValueError("对词或对白区间无效")
        if result and a <= result[-1][1]:
            result[-1] = (result[-1][0], max(b, result[-1][1]))
        else:
            result.append((a, b))
    return result


def word_times(path, grid):
    if not path:
        return []
    data = read(path)
    if data.get("audio_id") and grid.get("audio_id") and data["audio_id"] != grid["audio_id"]:
        raise ValueError("拍点和对词文件属于不同歌曲")
    rows = data.get("words")
    if data.get("status", "complete") != "complete" or not rows:
        return []
    if any(w.get("success", True) is not True or w.get("start_s") is None
           or w.get("end_s") is None for w in rows):
        return []
    return merge((number(w["start_s"]), number(w["end_s"])) for w in rows)


def candidates(args):
    length = args.end - args.start
    if length <= 0 or not 0 <= args.max_change < 1 or args.limit < 1:
        raise ValueError("结束须晚于开始，倍率变化上限须在 [0,1)，条数须为正")
    grid = read(args.analysis)
    marks = []
    prev = -1
    for row in grid.get("beats") or []:
        t, pos = number(row["time_s"]), number(row["bar_position"])
        if t <= prev or pos < 1 or not pos.is_integer():
            raise ValueError("拍点时间须严格递增，小节内序号须为正整数")
        prev = t
        if pos == 1 and args.source[0] <= t <= args.source[1]:
            marks.append(t)
    if len(marks) < 2:
        raise ValueError("源范围内不足两个实测小节首拍，请检查分析进度、数据或区间")
    sections = []
    for s in grid.get("sections") or []:
        lo, hi = number(s["start_s"]), number(s["end_s"])
        if hi <= lo:
            raise ValueError("段落区间无效")
        sections.append((lo, hi, " ".join(str(s.get("label") or "?").split())))
    speech = merge((max(args.start, a), min(args.end, b)) for a, b in args.dialogue
                   if b > args.start and a < args.end)
    words = word_times(args.lyrics, grid)
    if not words or not speech:
        print("对词不完整或未提供区间内对白，重叠未知。", file=sys.stderr)
    else:
        print("重叠只计已对齐词，零秒也需实听核对。", file=sys.stderr)
    results = []
    for i, x in enumerate(marks):
        j = bisect.bisect_left(marks, x + length*(1-args.max_change)-1e-9, i+1)
        while j < len(marks) and marks[j]-x <= length*(1+args.max_change)+1e-9:
            y = marks[j]
            rate = (y-x)/length
            overlap = sum(max(0, min(b, args.start+(v-x)/rate) - max(a, args.start+(u-x)/rate))
                          for u, v in words if u < y and v > x for a, b in speech)
            label = "/".join(lab for a, b, lab in sections if a < y and b > x) or "?"
            error = y-x-length
            shown = f"{overlap:.4f}" if words and speech else "?"
            results.append((round(overlap, 8), abs(error), x,
                            f"{x:.5f}\t{y:.5f}\t{j-i}\t{error:+.5f}\t{rate:.6f}\t{label}\t{shown}"))
            j += 1
    if not results:
        raise ValueError("允许的倍率内没有合适的整小节，请换乐句、改落点或手工剪接")
    print("源入秒\t源出秒\t小节数\t原速误差秒\t播放倍率\t段落\t对词重叠秒")
    for result in sorted(results)[:args.limit]:
        print(result[-1])


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="按两处画面落点寻找歌曲小节，误差为源长减画面长。只输出候选。")
    p.add_argument("analysis")
    p.add_argument("--start", type=number, required=True)
    p.add_argument("--end", type=number, required=True)
    p.add_argument("--source", type=interval, metavar="入秒:出秒", default=(0, math.inf))
    p.add_argument("--lyrics", help="同一首歌的对词 JSON")
    p.add_argument("--dialogue", type=interval, metavar="画面入秒:出秒", action="append", default=[])
    p.add_argument("--max-change", type=number, default=0.04)
    p.add_argument("--limit", type=int, default=6)
    try:
        candidates(p.parse_args())
    except (ValueError, TypeError, IndexError, KeyError, AttributeError, OSError, OverflowError) as exc:
        p.error(str(exc) if isinstance(exc, (OSError, ValueError)) and not str(exc).startswith("could not convert")
                else "请检查拍点、段落或对词字段的格式")
