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
    [StructLayout(LayoutKind.Sequential)]
    private struct BinInfo { public int cbSize; public long bytes; public long count; }
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    private static extern int SHQueryRecycleBinW(string root,ref BinInfo info);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    private static extern bool GetVolumeNameForVolumeMountPointW(string root,StringBuilder name,uint count);

    // Read only. Never alter the user's bin policy or purge an existing item.
    private static int BinRoom(string drive) {
        if (drive.Length!=1 || drive[0]<'A' || drive[0]>'Z') return 2;
        // Editor databases can contain active references that are not visible
        // in project-side text files. Defer the batch while an editor is open.
        foreach(var editor in new[]{"Resolve","Adobe Premiere Pro","AfterFX","AvidMediaComposer"}) {
            var active=System.Diagnostics.Process.GetProcessesByName(editor);
            foreach(var process in active)process.Dispose();
            if(active.Length!=0)return 2;
        }
        var root=drive+@":\";
        var vol=new DriveInfo(root);
        if(vol.DriveType!=DriveType.Fixed || vol.DriveFormat!="NTFS")return 2;
        var name=new StringBuilder(128);
        if(!GetVolumeNameForVolumeMountPointW(root,name,128))return 2;
        var id=name.ToString().Substring(10).TrimEnd('\\');
        if(id.Length!=38 || !id.StartsWith("{"))return 2;
        var bucket=@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket";
        var key=bucket+@"\Volume\"+id;
        if(Convert.ToInt32(Microsoft.Win32.Registry.GetValue(bucket,"NukeOnDelete",0))!=0 ||
           Convert.ToInt32(Microsoft.Win32.Registry.GetValue(key,"NukeOnDelete",0))!=0 ||
           Convert.ToInt32(Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer","NoRecycleFiles",0))!=0)return 2;
        var limit=Convert.ToInt64(Microsoft.Win32.Registry.GetValue(key,"MaxCapacity",0));
        if(limit<=0 || limit>2147483647)return 2;
        var info=new BinInfo();info.cbSize=Marshal.SizeOf(typeof(BinInfo));
        if(SHQueryRecycleBinW(root,ref info)!=0 || info.bytes<0)return 2;
        var sid=System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
        Console.WriteLine(sid+"|"+(limit*1048576L)+"|"+info.bytes);
        return 0;
    }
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
            if(args.Length==2 && args[0]=="--recycle-room") return BinRoom(args[1]);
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
