"""Exercise the sound skill's CLI with a synthetic clip and no project assets."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPTS = Path(__file__).resolve().parents[1] / "skills/short-film-sound-director/scripts"
HEADER = "start_s\tend_s\ttext\n"
LINES = "0.125\t0.875\t真好，回来了！\n1.25\t2.0\t我在这儿。\n"


class CliTest(unittest.TestCase):
    def cli(self, script, *args, success=True):
        result = subprocess.run(
            [sys.executable, "-B", "-X", "utf8", SCRIPTS / script, *args],
            cwd=self.root, capture_output=True, encoding="utf-8",
        )
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.sheet = self.root / "听写表.tsv"


class StandaloneSubtitles(CliTest):
    def test_standalone_and_readback(self):
        rows = ('59.9995\t60.55\t“走……走！”\\n—等我！\n'
                '3600\t3601.42\tHi,  Sam!  你还好吗？\n')
        self.sheet.write_text(HEADER + rows, encoding="utf-8-sig")
        original = self.sheet.read_bytes()
        path = self.root / "交付.srt"
        args = ("subtitles.py", self.sheet, "--duration", "3601.42")
        self.cli(*args, "--out", path)
        self.assertEqual(self.sheet.read_bytes(), original)
        self.assertEqual(path.read_text("utf-8").strip(),
                         "1\n00:01:00,000 --> 00:01:00,550\n走 走\n等我\n\n"
                         "2\n01:00:00,000 --> 01:00:01,420\nHi Sam 你还好吗")
        self.cli(*args, "--check", path)
        path.write_text(path.read_text("utf-8").replace("等我", "等我。"), encoding="utf-8")
        self.cli(*args, "--check", path, success=False)
        self.cli(*args, "--out", path, success=False)
        self.assertIn("等我。", path.read_text("utf-8"))

    def test_no_broken_cue_or_empty_export(self):
        for row in ("", "0\t1\t……", "0\t1\t3.5元", "0\t1\t涨了10%", "0\t1\t<i>你好</i>",
                    "1\t1.0001\t太短", "nan\t2\t无效时间", "-1\t1\t负入点", "2\t1\t倒置"):
            with self.subTest(row=row):
                self.sheet.write_text(HEADER + row, encoding="utf-8")
                path = self.root / "交付.srt"
                self.cli("subtitles.py", self.sheet, "--duration", "2", "--out", path, success=False)
                self.assertFalse(path.exists())


class SoundSubtitles(CliTest):
    def setUp(self):
        super().setUp()
        clip = self.root / "短片.mp4"
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error",
            "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=2",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
            "-c:v", "libx264", "-c:a", "aac", clip,
        ], check=True)
        work = self.root / "工作"
        self.cli("spot.py", clip, "--out", work, "--no-sheets")
        self.assertFalse(list(work.glob("sheet-*.jpg")))
        self.plan = work / "mix.json"
        self.sheet = work / "subtitles.tsv"
        self.data = json.loads(self.plan.read_text("utf-8"))
        self.assertEqual(self.data["subtitles"], "subtitles.tsv")
        self.assertEqual(self.sheet.read_text("utf-8-sig"), HEADER)

    def test_preview_and_audio(self):
        baseline = self.root / "无对白"
        self.cli("mix.py", self.plan, "--out", baseline)
        self.assertFalse(list(baseline.rglob("*.srt")))
        self.sheet.write_text(HEADER + LINES, encoding="utf-8")

        def snapshot():
            return {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

        before = snapshot()
        self.cli("mix.py", self.plan, "--check")
        self.assertEqual(snapshot(), before)
        out = self.root / "交付"
        self.cli("mix.py", self.plan, "--out", out, "--preview")
        self.assertTrue((out / "preview.mp4").is_file())
        self.assertEqual(
            (out / "preview.srt").read_text("utf-8-sig").strip(),
            "1\n00:00:00,125 --> 00:00:00,875\n真好 回来了\n\n"
            "2\n00:00:01,250 --> 00:00:02,000\n我在这儿",
        )
        report = json.loads((out / "report.json").read_text("utf-8"))
        self.assertEqual(report["subtitles"]["file"], "preview.srt")
        self.assertEqual(report["subtitles"]["count"], 2)
        self.assertEqual((out / "MASTER.wav").read_bytes(), (baseline / "MASTER.wav").read_bytes())

    def test_master_subtitles(self):
        self.sheet.write_text(HEADER + LINES, encoding="utf-8")
        out = self.root / "混音"
        self.cli("mix.py", self.plan, "--out", out)
        self.cli("subtitles.py", self.sheet, "--picture", self.root / "短片.mp4",
                 "--check", out / "MASTER.srt")
        self.assertIn("MASTER.srt", (out / "导入说明.txt").read_text("utf-8"))

    def test_legacy_plan_ignores_unlinked_sheet(self):
        del self.data["subtitles"]
        self.plan.write_text(json.dumps(self.data), encoding="utf-8")
        self.sheet.write_text(HEADER + LINES, encoding="utf-8")
        out = self.root / "旧工程"
        self.cli("mix.py", self.plan, "--out", out)
        self.assertFalse(list(out.rglob("*.srt")))

    def test_check_rejects_out_of_bounds_and_overlap(self):
        for rows in ("1\t2.001\t越界\n", "0\t1.1\t前句\n1\t2\t后句\n"):
            with self.subTest(rows=rows):
                self.sheet.write_text(HEADER + rows, encoding="utf-8")
                self.cli("mix.py", self.plan, "--check", success=False)


if __name__ == "__main__":
    unittest.main()
