using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

internal static class WindowsUpdate
{
    private static int Main(string[] args)
    {
        if (args.Length != 7) return 2;
        string executable = args[1];
        string setup = args[2];
        string ready = args[3];
        string errorFile = args[4];
        string dataDir = args[5];
        bool parentExited = false;

        try
        {
            using (Process parent = Process.GetProcessById(int.Parse(args[0])))
            {
                // Acquire the real process handle before telling Electron to quit.
                IntPtr handle = parent.Handle;
                File.WriteAllText(ready, "ready");
                if (!parent.WaitForExit(120000))
                    throw new TimeoutException("Cubicle did not exit before installation.");
            }
            parentExited = true;
            WaitForAppChildren(executable);
            string installDir = Path.GetDirectoryName(executable);
            string previousVersion = FileVersionInfo.GetVersionInfo(executable).ProductVersion;
            using (Process installer = Start(setup, "/S --updated /D=" + installDir, dataDir))
            {
                installer.WaitForExit();
                if (installer.ExitCode != 0)
                    throw new InvalidOperationException("NSIS exit code " + installer.ExitCode);
            }
            if (FileVersionInfo.GetVersionInfo(executable).ProductVersion == previousVersion)
                throw new InvalidOperationException("NSIS did not replace the installed executable.");
        }
        catch (Exception error)
        {
            Report(errorFile, error);
        }

        if (!parentExited || !File.Exists(executable)) return 1;
        try
        {
            Start(executable, args[6] == "1" ? "--no-sandbox" : "", dataDir).Dispose();
            return 0;
        }
        catch (Exception error)
        {
            Report(errorFile, error);
            return 1;
        }
    }

    private static Process Start(string file, string arguments, string dataDir)
    {
        var info = new ProcessStartInfo(file, arguments);
        info.WorkingDirectory = dataDir;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.EnvironmentVariables["CUBICLE_DATA_DIR"] = dataDir;
        return Process.Start(info);
    }

    private static void WaitForAppChildren(string executable)
    {
        var elapsed = Stopwatch.StartNew();
        foreach (Process process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(executable)))
        {
            using (process)
            {
                string image;
                try { image = process.MainModule.FileName; }
                catch (InvalidOperationException) { continue; }
                catch (Win32Exception) { continue; }
                if (!String.Equals(executable, image, StringComparison.OrdinalIgnoreCase)) continue;
                int remaining = Math.Max(0, 30000 - (int)elapsed.ElapsedMilliseconds);
                if (!process.WaitForExit(remaining))
                    throw new TimeoutException("A Cubicle process still has the installation open.");
            }
        }
    }

    private static void Report(string file, Exception error)
    {
        File.WriteAllText(file, error.Message, new UTF8Encoding(false));
    }
}
