"""独立临时 SQLite 快照校验。python -B tests/test_export.py"""
import csv
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engine.export import FILES, export_all, safe, timecode


class TestExport(unittest.TestCase):
    def setUp(self):
        ctx = TemporaryDirectory()
        self.addCleanup(ctx.cleanup)
        self.base = Path(ctx.name)
        self.db = self.base/'库#1 %.sqlite3'
        self.dest = self.base/'export'
        self.root = self.base/'音库'
        self.root.mkdir()
        con = sqlite3.connect(self.db)
        con.executescript('create table assets(status text,payload text);create table meta(key text primary key,value text);')
        con.execute("insert into meta values('root',?)",(json.dumps(str(self.root)),))
        self.rows = []
        for i, (status, confidence, flags) in enumerate([
            ('ok','弱',[]),('ok','强',['证据冲突']),('ok','中',['部分核听']),
            ('ok','强',[]),('ok','中',['低频突出']),('silent','弱',[]),('error','弱',[])]):
            x = dict(id=str(i),rel=f'目录/{i}.wav',name=f'{i}.wav',confidence=confidence,
                     flags=flags,reviewed=i==3,duration=61.5,kind='音效',label='敲门',
                     caption='  =1+2',review_note='@审核',error='-错误' if status=='error' else '',
                     alternatives=[dict(label='敲击',score=0.4)],peak_db=-1.2)
            if i in (2,3,4):
                x.update(lang='zh',segments=[dict(start=59.9999,end=60.55,text='+你好',confidence=.95)])
            if i==2:
                x.update(audit=dict(start=59,end=61,heard='你好',note='局部核听'),
                         premium=True,roles=['body','tail'],sync={'body':0,'tail':60.125},
                         role_evidence='实听结合波形',source='高级感音效',passages=[
                           dict(start=0,end=2.25,label='金属',category='fx_metal',confidence=.83,reason='@预估'),
                           dict(start=59,end=61,label='人声',category='voice',confidence=.67,reason='分类变化')])
                x['segments'][0].update(alias='=你好',source='波形对齐')
            if i==5:
                x['premium']=True
            con.execute('insert into assets values(?,?)',(status,json.dumps(x)))
            self.rows.append(x)
        con.commit()
        con.close()

    def csv(self,i):
        path = self.dest/FILES[i]
        self.assertTrue(path.read_bytes().startswith(b'\xef\xbb\xbf'))
        with path.open(encoding='utf-8-sig',newline='') as f:
            rows = list(csv.DictReader(f))
        self.assertTrue(all(None not in r and None not in r.values() for r in rows))
        return rows

    def test_full(self):
        old = self.db.read_bytes()
        self.assertEqual(export_all(self.db,self.dest),dict(zip(FILES,[7,3,2,3,5,1,2])))
        self.assertEqual(old,self.db.read_bytes())
        self.assertFalse(list(self.root.iterdir()))
        self.assertEqual(self.csv(0)[0]['峰值dB'],'-1.2')
        self.assertEqual(self.csv(0)[0]['声音描述'],"'  =1+2")
        self.assertEqual([x['素材ID'] for x in self.csv(1)],['0','1','2'])
        self.assertEqual([x['状态'] for x in self.csv(2)],['静音','解码失败'])
        self.assertEqual(self.csv(3)[0]['起点时间码'],'00:01:00.000')
        self.assertIn('你好',self.csv(3)[0]['核听详情'])
        self.assertEqual(self.csv(3)[0]['整条已核听'],'否')
        self.assertEqual(self.csv(3)[1]['整条已核听'],'是')
        self.assertEqual(self.csv(3)[0]['台词片段'],"'+你好")
        slate = [json.loads(s) for s in (self.dest/FILES[4]).read_text('utf8').splitlines()]
        self.assertEqual([s['id'] for s in slate],list('01234'))
        self.assertEqual(slate[0]['caption'],'=1+2')
        self.assertTrue(all(s['status']=='ok' for s in slate))

    def test_premium(self):
        export_all(self.db,self.dest)
        source = self.csv(0)
        self.assertEqual(source[2]['高级感音效'],'是')
        self.assertEqual(source[2]['可用声部'],'body、tail')
        self.assertEqual(source[2]['声部判断来源'],'实听结合波形')
        self.assertEqual(source[2]['来源'],'高级感音效')
        self.assertEqual(source[0]['来源'],'目录')
        self.assertEqual(source[2]['长录音候选数'],'2')
        premium = self.csv(5)
        self.assertEqual([x['素材ID'] for x in premium],['2'])
        self.assertEqual(premium[0]['推荐对点（秒）'],'body 0、tail 60.125')
        self.assertEqual(premium[0]['核听听感'],'你好')
        self.assertIn('局部核听',premium[0]['注意事项'])
        passages = self.csv(6)
        self.assertEqual(len(passages),2)
        self.assertTrue(all('自动候选' in x['定位性质'] for x in passages))
        self.assertEqual(passages[0]['起点时间码'],'00:00:00.000')
        self.assertEqual(passages[0]['判断理由'],"'@预估")
        self.assertEqual(self.csv(3)[0]['中文别名'],"'=你好")
        self.assertEqual(self.csv(3)[0]['转录来源'],'波形对齐')

    def test_cli(self):
        cp = subprocess.run([sys.executable,'-X','utf8','-B',str(Path(__file__).resolve().parents[1]/'engine/export.py'),
                             '--db',str(self.db)],capture_output=True,check=True)
        self.assertEqual(json.loads(cp.stdout)[FILES[0]],7)
        self.assertTrue((self.dest/FILES[0]).is_file())

    def test_failure(self):
        with self.assertRaises(ValueError):
            export_all(self.db,self.root)
        export_all(self.db,self.dest)
        old = [(self.dest/f).read_bytes() for f in FILES]
        con = sqlite3.connect(self.db)
        con.execute("insert into assets values('ok','bad')")
        con.commit()
        con.close()
        with self.assertRaises(ValueError):
            export_all(self.db,self.dest)
        self.assertEqual(old,[(self.dest/f).read_bytes() for f in FILES])

    def test_cells(self):
        for v in ['\t=23','  -4','@run','+3','＝2','\ufeff@x','\rxyz']:
            self.assertTrue(safe(v).startswith("'"))
        self.assertEqual(timecode(3601.023),'01:00:01.023')


if __name__=='__main__':
    unittest.main()
