using System;
using System.Collections.Specialized;
using System.IO;
using System.Text;
using System.Windows.Forms;
using System.Runtime.InteropServices;

// Windows CF_HDROP and Preferred DropEffect = DROPEFFECT_COPY.
internal static class SlateClipboard {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern uint GetFileAttributesW(string path);
    private static int Visible() {
        Console.OutputEncoding = new UTF8Encoding(false);
        string line;
        while ((line=Console.ReadLine())!=null) {
            var path=line.Replace('/', '\\');
            if(path.Length<3 || path[1]!=':' || path[2]!='\\') {Console.WriteLine("0");continue;}
            var attr=GetFileAttributesW(@"\\?\"+path);
            // Hidden, System, ReparsePoint, Offline, RecallOnOpen, RecallOnDataAccess.
            const uint blocked=0x2 | 0x4 | 0x400 | 0x1000 | 0x40000 | 0x400000;
            Console.WriteLine(attr!=0xFFFFFFFF && (attr & blocked)==0 ? "1" : "0");
        }
        return 0;
    }
    [STAThread]
    static int Main(string[] args) {
        try {
            Console.InputEncoding = new UTF8Encoding(false);
            if(args.Length==1 && args[0]=="--visible") return Visible();
            if(args.Length!=0) return 2;
            var paths = new StringCollection();
            string path;
            while ((path = Console.ReadLine()) != null) {
                if (path.Length == 0) continue;
                if (paths.Count >= 200 || !File.Exists(path) || !Path.IsPathRooted(path)) return 2;
                paths.Add(Path.GetFullPath(path));
            }
            if (paths.Count == 0) return 2;
            var data = new DataObject();
            data.SetFileDropList(paths);
            data.SetData("Preferred DropEffect", new MemoryStream(BitConverter.GetBytes(1)));
            Clipboard.SetDataObject(data, true, 10, 100);
            return 0;
        } catch { return 1; }
    }
}
