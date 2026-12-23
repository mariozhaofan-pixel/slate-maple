"""Export picture-relative, heard dialogue from a UTF-8 cue sheet. No transcription."""
import argparse
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
import re
import sys
import unicodedata

HEADER = "start_s end_s text"


def milliseconds(value):
    try:
        seconds = Decimal(str(value))
    except InvalidOperation:
        raise ValueError(f"无效秒数 {value!r}") from None
    if not seconds.is_finite() or not 0 <= seconds < 360000:
        raise ValueError(f"秒数越界 {value!r}")
    return int((seconds * 1000).to_integral_value(rounding=ROUND_HALF_UP))


def stamp(ms):
    seconds, fraction = divmod(ms, 1000)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02},{fraction:03}"


def clean_line(raw):
    # Don't turn a price, decimal, date or time into a different spoken value.
    if re.search(r"\d[.．:：/／~～–—-]\d|\d,\d{3}\b|[+＋−-]\d|[%％‰℃°￥¥$€£]", raw):
        raise ValueError("请按实际读法写出数字和单位，再去标点")
    if re.search(r"<[^>]*>|\{\\|\\[Nn]", raw):
        raise ValueError("正文不含字幕标签或转义指令")
    raw = re.sub(r"(?<=[A-Za-z])['’](?=[A-Za-z])", "", raw)
    chars = (ch if unicodedata.category(ch)[0] in "LMN" else " " for ch in raw)
    text = " ".join("".join(chars).split())
    if not any(unicodedata.category(ch)[0] in "LN" for ch in text):
        raise ValueError("去标点后没有台词")
    return text


def read_cues(sheet, duration):
    limit = milliseconds(duration)
    cues = []
    with sheet.open(encoding="utf-8-sig") as source:
        if source.readline().rstrip("\n").split("\t") != HEADER.split():
            raise ValueError(f"{sheet.name} 需要制表符分隔的表头 {HEADER}")
        for n, line in enumerate(source, 2):
            if line == "\n":
                continue
            try:
                row = line.rstrip("\n").split("\t")
                if len(row) != 3:
                    raise ValueError("每条需要入秒、出秒和正文三列")
                start, end = map(milliseconds, row[:2])
                if not start < end <= limit:
                    raise ValueError("毫秒取整后须有正时长且不越过片尾")
                if cues and start < cues[-1][1]:
                    raise ValueError("字幕逆序或重叠，复听后调整或合成双行")
                lines = row[2].split(r"\n")
                if len(lines) > 2:
                    raise ValueError("每条最多两行，请按停顿拆条")
                cues.append((start, end, "\n".join(map(clean_line, lines))))
            except ValueError as exc:
                raise ValueError(f"{sheet.name} 第 {n} 行 {exc}") from exc
    return cues


def srt_text(cues):
    if not cues:
        raise ValueError("没有台词，不生成空字幕文件")
    return "".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n"
                   for i, (a, b, text) in enumerate(cues, 1))


def verify_srt(path, cues):
    if path.read_text(encoding="utf-8-sig").rstrip("\n") != srt_text(cues).rstrip("\n"):
        raise ValueError(f"{path.name} 的序号、时间码或无标点正文与听写表不符")


def export_srt(path, cues):
    if path.suffix.lower() != ".srt" or path.resolve().is_relative_to(Path(__file__).resolve().parents[1]):
        raise ValueError("请选择技能目录外的新 .srt 文件")
    content = srt_text(cues)
    with path.open("x", encoding="utf-8", newline="\r\n") as dest:
        dest.write(content)
    verify_srt(path, cues)
    return dict(file=path.name, count=len(cues))


def main():
    parser = argparse.ArgumentParser(description="从成片听写表导出或核对无标点 SRT")
    parser.add_argument("sheet", type=Path)
    basis = parser.add_mutually_exclusive_group(required=True)
    basis.add_argument("--picture", type=Path, help="锁画或最终对画视频")
    basis.add_argument("--duration", help="无视频时的最终时间线总秒数")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--out", type=Path, help="新 SRT 路径")
    action.add_argument("--check", type=Path, help="只读核对已有 SRT")
    args = parser.parse_args()
    duration = args.duration
    if args.picture:
        from media import picture
        duration = picture(args.picture)["duration"]
    cues = read_cues(args.sheet, duration)
    if args.out:
        export_srt(args.out, cues)
    else:
        verify_srt(args.check, cues)
    print(f"{args.out or args.check} 共 {len(cues)} 条，格式与听写表一致，声画同步须实听复核")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError) as exc:
        sys.exit(f"字幕未通过 {exc}")
