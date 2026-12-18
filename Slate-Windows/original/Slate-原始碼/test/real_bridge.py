# 真機測試用的橋：把 App 的 desktop API 接到「真的」macOS。
#   · 檔案系統：真的讀寫，但只限一個沙盒資料夾（root），出了這個資料夾一律拒絕
#   · 子程序：真的執行，但只限下面這幾個 macOS 內建的唯讀工具
#   · 廢紙簍、打開檔案：不真的做，只記錄下來
# 只綁 127.0.0.1，每次啟動換一組隨機 token；由 real.py 啟動，測完就關。
import base64, json, os, secrets, shutil, subprocess, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ALLOWED = {'/usr/bin/qlmanage', '/usr/bin/mdls', '/usr/bin/sips', '/usr/bin/avmediainfo', '/usr/bin/afinfo'}


class Bridge:
    def __init__(self, root):
        self.root = os.path.realpath(root)
        self.token = secrets.token_hex(16)
        self.procs = {}
        self.calls = []    # 每個被啟動的指令：[工具, 檔名, 秒數, 回傳碼]
        self.killed = []   # 被 App 超時中止的：工具 + 檔名
        self.opened = []
        self.lock = threading.Lock()

    def path(self, p):
        if not isinstance(p, str) or not p:
            raise OSError('EINVAL: path')
        if p.startswith('~/'):
            p = os.path.join(self.root, p[2:])
        rp = os.path.realpath(p)
        if rp != self.root and not rp.startswith(self.root + os.sep):
            raise OSError('EPERM: outside sandbox: ' + p)
        return rp

    def stat(self, p, follow=True):
        st = os.stat(p) if follow else os.lstat(p)
        import stat as S
        return {'size': st.st_size, 'mode': st.st_mode, 'mtimeMs': st.st_mtime * 1000, 'ctimeMs': st.st_ctime * 1000,
                'birthtimeMs': getattr(st, 'st_birthtime', st.st_mtime) * 1000, 'isFile': S.S_ISREG(st.st_mode),
                'isDirectory': S.S_ISDIR(st.st_mode), 'isSymbolicLink': S.S_ISLNK(st.st_mode)}

    def call(self, m):
        op = m['op']
        if op == 'readFile':
            data = open(self.path(m['path']), 'rb').read()
            return {'text': data.decode('utf-8', 'replace')} if m.get('enc') == 'utf8' else {'b64': base64.b64encode(data).decode()}
        if op == 'writeFile':
            data = m['text'].encode('utf-8') if 'text' in m else base64.b64decode(m['b64'])
            with open(self.path(m['path']), 'wb') as f:
                f.write(data)
            return None
        if op == 'readdir':
            out = []
            for e in os.scandir(self.path(m['path'])):
                out.append({'name': e.name, 'isFile': e.is_file(follow_symlinks=False), 'isDirectory': e.is_dir(follow_symlinks=False), 'isSymbolicLink': e.is_symlink()})
            return out
        if op in ('stat', 'lstat'):
            return self.stat(self.path(m['path']), op == 'stat')
        if op == 'exists':
            return os.path.exists(self.path(m['path']))
        if op == 'mkdir':
            p = self.path(m['path'])
            os.makedirs(p, exist_ok=True) if m.get('recursive') else os.mkdir(p)
            return None
        if op == 'rm':
            p = self.path(m['path'])
            if p == self.root:
                raise OSError('EPERM: refusing to remove sandbox root')
            if os.path.isdir(p) and not os.path.islink(p):
                if not m.get('recursive'):
                    raise OSError('EISDIR: ' + p)
                shutil.rmtree(p)
            elif os.path.lexists(p):
                os.remove(p)
            elif not m.get('force'):
                raise OSError('ENOENT: ' + p)
            return None
        if op == 'rmdir':
            os.rmdir(self.path(m['path']))
            return None
        if op == 'rename':
            os.rename(self.path(m['from']), self.path(m['to']))
            return None
        if op == 'copyFile':
            shutil.copyfile(self.path(m['from']), self.path(m['to']))
            return None
        if op == 'realpath':
            return self.path(m['path'])
        if op == 'trash':
            p = self.path(m['path'])
            t = os.path.join(self.root, '.Trash')
            os.makedirs(t, exist_ok=True)
            shutil.move(p, os.path.join(t, os.path.basename(p)))
            return None
        if op == 'open':
            self.opened.append(m['path'])
            return None
        if op == 'spawn':
            cmd, args = m['cmd'], [str(a) for a in m.get('args', [])]
            if cmd not in ALLOWED:
                raise OSError('EPERM: command not allowed in test bridge: ' + cmd)
            for a in args:
                if a.startswith('/'):
                    self.path(a)  # 路徑參數也只能在沙盒裡
            import time
            t0 = time.time()
            proc = subprocess.Popen([cmd] + args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            with self.lock:
                self.procs[m['id']] = proc
            out, err = proc.communicate()
            with self.lock:
                self.procs.pop(m['id'], None)
            code = proc.returncode
            self.calls.append([os.path.basename(cmd), os.path.basename(args[-1]) if args else '', round(time.time() - t0, 2), code])
            return {'code': code if code >= 0 else None, 'signal': None if code >= 0 else 'SIG%d' % -code,
                    'stdout': out.decode('utf-8', 'replace'), 'stderr': err.decode('utf-8', 'replace')}
        if op == 'kill':
            with self.lock:
                proc = self.procs.get(m['id'])
            if not proc:
                raise OSError('ESRCH: no such process')
            self.killed.append(os.path.basename(proc.args[0]) + ' ' + os.path.basename(proc.args[-1]))
            proc.kill()
            return None
        raise OSError('ENOSYS: ' + op)


def serve(root):
    bridge = Bridge(root)

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, obj):
            body = json.dumps(obj).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            try:
                m = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
                if m.get('token') != bridge.token:
                    return self._send({'error': 'EPERM: bad token'})
                self._send({'result': bridge.call(m)})
            except FileNotFoundError as e:
                self._send({'error': 'ENOENT: ' + str(e)})
            except FileExistsError as e:
                self._send({'error': 'EEXIST: ' + str(e)})
            except Exception as e:
                msg = str(e)
                self._send({'error': msg if msg[:1] == 'E' and ':' in msg[:12] else 'EIO: ' + msg})

    srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, bridge
