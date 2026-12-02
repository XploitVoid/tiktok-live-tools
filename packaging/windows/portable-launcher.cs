// packaging/windows/portable-launcher.cs
// Single-file Windows portable launcher stub for TikTok LIVE Recorder.
// Compiled with built-in .NET Framework 4.x csc.exe (C# 5 syntax only).

using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace TikTokLiveRecorder.Portable
{
    internal sealed class ChildProcessJob : IDisposable
    {
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JobObjectLimitKillOnJobClose = 0x00002000;

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private IntPtr _handle;

        private ChildProcessJob(IntPtr handle)
        {
            _handle = handle;
        }

        public static ChildProcessJob TryCreate()
        {
            IntPtr hJob = IntPtr.Zero;
            IntPtr infoPtr = IntPtr.Zero;
            try
            {
                hJob = CreateJobObject(IntPtr.Zero, null);
                if (hJob == IntPtr.Zero) return null;

                JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;
                int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                infoPtr = Marshal.AllocHGlobal(size);
                Marshal.StructureToPtr(info, infoPtr, false);

                if (!SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, infoPtr, (uint)size))
                {
                    CloseHandle(hJob);
                    return null;
                }
                IntPtr owned = hJob;
                hJob = IntPtr.Zero;
                return new ChildProcessJob(owned);
            }
            catch
            {
                if (hJob != IntPtr.Zero)
                {
                    try { CloseHandle(hJob); } catch {}
                }
                return null;
            }
            finally
            {
                if (infoPtr != IntPtr.Zero)
                {
                    Marshal.FreeHGlobal(infoPtr);
                }
            }
        }

        public bool TryAssign(Process proc)
        {
            if (_handle == IntPtr.Zero || proc == null) return false;
            try
            {
                return AssignProcessToJobObject(_handle, proc.Handle);
            }
            catch
            {
                return false;
            }
        }

        public void Dispose()
        {
            if (_handle != IntPtr.Zero)
            {
                try { CloseHandle(_handle); } catch {}
                _handle = IntPtr.Zero;
            }
        }
    }

    internal sealed class SubStream : Stream
    {
        private readonly Stream _baseStream;
        private readonly long _baseOffset;
        private readonly long _length;
        private long _position;

        public SubStream(Stream baseStream, long baseOffset, long length)
        {
            if (baseStream == null) throw new ArgumentNullException("baseStream");
            if (!baseStream.CanSeek) throw new ArgumentException("Base stream must be seekable.");
            if (baseOffset < 0 || length < 0) throw new ArgumentOutOfRangeException("baseOffset");
            _baseStream = baseStream;
            _baseOffset = baseOffset;
            _length = length;
            _position = 0;
        }

        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return _length; } }

        public override long Position
        {
            get { return _position; }
            set
            {
                if (value < 0 || value > _length) throw new ArgumentOutOfRangeException("value");
                _position = value;
            }
        }

        public override void Flush()
        {
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            if (buffer == null) throw new ArgumentNullException("buffer");
            if (offset < 0 || count < 0 || offset + count > buffer.Length) throw new ArgumentOutOfRangeException("count");
            if (_position >= _length || count == 0) return 0;

            long remaining = _length - _position;
            int toRead = count < remaining ? count : (int)remaining;
            _baseStream.Seek(_baseOffset + _position, SeekOrigin.Begin);
            int read = _baseStream.Read(buffer, offset, toRead);
            _position += read;
            return read;
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            long next;
            if (origin == SeekOrigin.Begin) next = offset;
            else if (origin == SeekOrigin.Current) next = _position + offset;
            else if (origin == SeekOrigin.End) next = _length + offset;
            else throw new ArgumentOutOfRangeException("origin");

            if (next < 0 || next > _length) throw new IOException("Attempted to seek outside SubStream bounds.");
            _position = next;
            return _position;
        }

        public override void SetLength(long value)
        {
            throw new NotSupportedException();
        }

        public override void Write(byte[] buffer, int offset, int count)
        {
            throw new NotSupportedException();
        }
    }

    internal static class Program
    {
        private const string Magic = "TLRPACK1";
        private const int TrailerSize = 56;
        private const string ReadyFileName = ".ready";

        private static long ReadInt64LE(byte[] buf, int offset)
        {
            long v = 0;
            for (int i = 7; i >= 0; i--)
            {
                v = (v << 8) | buf[offset + i];
            }
            return v;
        }

        private static string BytesToHex(byte[] bytes)
        {
            StringBuilder sb = new StringBuilder(bytes.Length * 2);
            for (int i = 0; i < bytes.Length; i++)
            {
                sb.Append(bytes[i].ToString("x2"));
            }
            return sb.ToString();
        }

        private static string QuoteArg(string arg)
        {
            if (arg == null) return "\"\"";
            if (arg.Length == 0) return "\"\"";
            bool needsQuotes = false;
            for (int i = 0; i < arg.Length; i++)
            {
                char c = arg[i];
                if (c == ' ' || c == '\t' || c == '"' || c == '\n' || c == '\v')
                {
                    needsQuotes = true;
                    break;
                }
            }
            if (!needsQuotes) return arg;

            StringBuilder sb = new StringBuilder();
            sb.Append('"');
            int backslashes = 0;
            for (int i = 0; i < arg.Length; i++)
            {
                char c = arg[i];
                if (c == '\\')
                {
                    backslashes++;
                }
                else if (c == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(c);
                }
            }
            if (backslashes > 0)
            {
                sb.Append('\\', backslashes * 2);
            }
            sb.Append('"');
            return sb.ToString();
        }

        private static string BuildArguments(string launcherJs, string[] args)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("--max-http-header-size=65536 ");
            sb.Append(QuoteArg(launcherJs));
            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    sb.Append(' ');
                    sb.Append(QuoteArg(args[i]));
                }
            }
            return sb.ToString();
        }

        private static bool IsCacheReady(string cacheDir, string expectedHashHex)
        {
            string readyPath = Path.Combine(cacheDir, ReadyFileName);
            string nodeExe = Path.Combine(cacheDir, "runtime", "node.exe");
            string launcherJs = Path.Combine(cacheDir, "app", "launcher.js");
            if (!File.Exists(readyPath) || !File.Exists(nodeExe) || !File.Exists(launcherJs))
            {
                return false;
            }
            try
            {
                string recorded = File.ReadAllText(readyPath, Encoding.UTF8).Trim();
                return string.Equals(recorded, expectedHashHex, StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static void VerifyPayloadHash(FileStream exeStream, long payloadOffset, long payloadLength, byte[] expectedSha256)
        {
            exeStream.Seek(payloadOffset, SeekOrigin.Begin);
            byte[] buffer = new byte[64 * 1024];
            long remaining = payloadLength;
            byte[] actual;
            using (SHA256 sha = SHA256.Create())
            {
                while (remaining > 0)
                {
                    int toRead = remaining < buffer.Length ? (int)remaining : buffer.Length;
                    int read = exeStream.Read(buffer, 0, toRead);
                    if (read <= 0)
                    {
                        throw new EndOfStreamException("Unexpected end of file while verifying portable payload.");
                    }
                    sha.TransformBlock(buffer, 0, read, null, 0);
                    remaining -= read;
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                actual = sha.Hash;
            }

            if (actual == null || actual.Length != expectedSha256.Length)
            {
                throw new InvalidDataException("Portable payload integrity check failed (invalid SHA-256 length).");
            }
            int diff = 0;
            for (int i = 0; i < actual.Length; i++)
            {
                diff |= actual[i] ^ expectedSha256[i];
            }
            if (diff != 0)
            {
                throw new InvalidDataException("Portable payload integrity check failed (SHA-256 mismatch).");
            }
        }

        private static void ExtractPayloadZip(FileStream exeStream, long payloadOffset, long payloadLength, string tempDir, string expectedHashHex)
        {
            string tempDirTrimmed = Path.GetFullPath(tempDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string tempDirPrefix = tempDirTrimmed + Path.DirectorySeparatorChar;
            byte[] copyBuf = new byte[64 * 1024];

            using (SubStream sub = new SubStream(exeStream, payloadOffset, payloadLength))
            using (ZipArchive archive = new ZipArchive(sub, ZipArchiveMode.Read, true))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string rawName = entry.FullName;
                    if (string.IsNullOrEmpty(rawName)) continue;

                    string rel = rawName.Replace('/', Path.DirectorySeparatorChar).TrimStart(Path.DirectorySeparatorChar);
                    if (string.IsNullOrEmpty(rel)) continue;

                    string destPath = Path.GetFullPath(Path.Combine(tempDirTrimmed, rel));
                    bool inside = destPath.StartsWith(tempDirPrefix, StringComparison.OrdinalIgnoreCase)
                        || string.Equals(destPath, tempDirTrimmed, StringComparison.OrdinalIgnoreCase);
                    if (!inside)
                    {
                        throw new InvalidDataException("Refusing zip entry outside target directory: " + rawName);
                    }

                    if (rawName.EndsWith("/") || rawName.EndsWith("\\"))
                    {
                        Directory.CreateDirectory(destPath);
                        continue;
                    }

                    string parent = Path.GetDirectoryName(destPath);
                    if (!string.IsNullOrEmpty(parent))
                    {
                        Directory.CreateDirectory(parent);
                    }

                    using (Stream entryStream = entry.Open())
                    using (FileStream outStream = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        int n;
                        while ((n = entryStream.Read(copyBuf, 0, copyBuf.Length)) > 0)
                        {
                            outStream.Write(copyBuf, 0, n);
                        }
                    }
                }
            }

            File.WriteAllText(Path.Combine(tempDirTrimmed, ReadyFileName), expectedHashHex, new UTF8Encoding(false));
        }

        private static void DeleteDirectoryWithRetry(string path, int maxAttempts, int delayMs)
        {
            for (int attempt = 1; attempt <= maxAttempts; attempt++)
            {
                if (!Directory.Exists(path)) return;
                try
                {
                    Directory.Delete(path, true);
                    return;
                }
                catch (IOException)
                {
                    if (attempt == maxAttempts) throw;
                }
                catch (UnauthorizedAccessException)
                {
                    if (attempt == maxAttempts) throw;
                }
                Thread.Sleep(delayMs);
            }
        }

        private static void MoveDirectoryWithRetry(string src, string dst, int maxAttempts, int delayMs)
        {
            for (int attempt = 1; attempt <= maxAttempts; attempt++)
            {
                try
                {
                    Directory.Move(src, dst);
                    return;
                }
                catch (IOException)
                {
                    if (attempt == maxAttempts) throw;
                }
                catch (UnauthorizedAccessException)
                {
                    if (attempt == maxAttempts) throw;
                }
                Thread.Sleep(delayMs);
            }
        }

        private static void CleanupOldCacheDirs(string cacheBase, string currentCacheDir)
        {
            try
            {
                string currentNorm = Path.GetFullPath(currentCacheDir).TrimEnd(Path.DirectorySeparatorChar);
                string[] dirs = Directory.GetDirectories(cacheBase, "r-*");
                for (int i = 0; i < dirs.Length; i++)
                {
                    string dirNorm = Path.GetFullPath(dirs[i]).TrimEnd(Path.DirectorySeparatorChar);
                    string name = Path.GetFileName(dirNorm);
                    if (string.Equals(dirNorm, currentNorm, StringComparison.OrdinalIgnoreCase)) continue;
                    if (name.IndexOf(".extract-", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        try
                        {
                            if (DateTime.UtcNow - Directory.GetLastWriteTimeUtc(dirNorm) < TimeSpan.FromMinutes(10))
                            {
                                continue;
                            }
                        }
                        catch
                        {
                            continue;
                        }
                    }
                    try
                    {
                        Directory.Delete(dirNorm, true);
                    }
                    catch
                    {
                    }
                }
            }
            catch
            {
            }
        }

        private static void EnsureExtracted(string exePath, long payloadOffset, long payloadLength, byte[] expectedSha256, string expectedHashHex, string cacheBase, string cacheDir)
        {
            Directory.CreateDirectory(cacheBase);
            string cacheKey = expectedHashHex.Substring(0, 16);
            string mutexName = "Local\\TikTokLiveRecorder-Extract-" + cacheKey;

            using (Mutex mutex = new Mutex(false, mutexName))
            {
                bool acquired = false;
                try
                {
                    try
                    {
                        acquired = mutex.WaitOne();
                    }
                    catch (AbandonedMutexException)
                    {
                        acquired = true;
                    }

                    if (IsCacheReady(cacheDir, expectedHashHex))
                    {
                        return;
                    }

                    Console.WriteLine("[portable] First-time setup: verifying and unpacking runtime (one-time)...");

                    string tempDir = cacheDir + ".extract-" + Process.GetCurrentProcess().Id;
                    try
                    {
                        if (Directory.Exists(tempDir))
                        {
                            DeleteDirectoryWithRetry(tempDir, 10, 150);
                        }
                        Directory.CreateDirectory(tempDir);

                        using (FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
                        {
                            VerifyPayloadHash(fs, payloadOffset, payloadLength, expectedSha256);
                            ExtractPayloadZip(fs, payloadOffset, payloadLength, tempDir, expectedHashHex);
                        }

                        if (Directory.Exists(cacheDir))
                        {
                            DeleteDirectoryWithRetry(cacheDir, 10, 200);
                        }
                        MoveDirectoryWithRetry(tempDir, cacheDir, 20, 250);
                        CleanupOldCacheDirs(cacheBase, cacheDir);
                        Console.WriteLine("[portable] Setup complete. Starting TikTok LIVE Recorder...");
                    }
                    finally
                    {
                        try
                        {
                            if (Directory.Exists(tempDir))
                            {
                                Directory.Delete(tempDir, true);
                            }
                        }
                        catch
                        {
                        }
                    }
                }
                finally
                {
                    if (acquired)
                    {
                        try
                        {
                            mutex.ReleaseMutex();
                        }
                        catch
                        {
                        }
                    }
                }
            }
        }

        private static string ResolvePortableDataDir(string exeDir)
        {
            if (exeDir.StartsWith("\\\\", StringComparison.Ordinal))
            {
                string uncFallback = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "TikTokLiveRecorder",
                    "data"
                );
                Directory.CreateDirectory(uncFallback);
                Console.WriteLine("[portable] Running from network share; storing data locally in: " + uncFallback);
                return uncFallback;
            }

            string preferred = Path.Combine(exeDir, "TikTokLiveRecorder-Data");
            try
            {
                Directory.CreateDirectory(preferred);
                string probe = Path.Combine(preferred, ".tlr_probe_" + Process.GetCurrentProcess().Id);
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                return preferred;
            }
            catch
            {
                string fallback = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "TikTokLiveRecorder",
                    "data"
                );
                Directory.CreateDirectory(fallback);
                Console.WriteLine("[portable] Folder beside EXE is read-only; storing data in: " + fallback);
                return fallback;
            }
        }

        private static void PauseIfInteractive()
        {
            try
            {
                if (string.Equals(Environment.GetEnvironmentVariable("TLR_NO_PAUSE"), "1", StringComparison.Ordinal))
                {
                    return;
                }
                if (Console.IsInputRedirected)
                {
                    return;
                }
                Console.WriteLine();
                Console.WriteLine("Press any key to exit...");
                Console.ReadKey(true);
            }
            catch
            {
            }
        }

        private static int Main(string[] args)
        {
            try
            {
                try
                {
                    Console.OutputEncoding = Encoding.UTF8;
                }
                catch
                {
                }
                try
                {
                    Console.Title = "TikTok LIVE Recorder";
                }
                catch
                {
                }

                string exePath = Assembly.GetExecutingAssembly().Location;
                if (string.IsNullOrEmpty(exePath) || !File.Exists(exePath))
                {
                    exePath = Process.GetCurrentProcess().MainModule.FileName;
                }
                exePath = Path.GetFullPath(exePath);
                string exeDir = Path.GetDirectoryName(exePath);

                long payloadOffset;
                long payloadLength;
                byte[] expectedSha256 = new byte[32];

                using (FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    long fileLen = fs.Length;
                    if (fileLen < TrailerSize)
                    {
                        throw new InvalidDataException("Executable does not contain a portable payload trailer.");
                    }

                    byte[] trailer = new byte[TrailerSize];
                    fs.Seek(fileLen - TrailerSize, SeekOrigin.Begin);
                    int totalRead = 0;
                    while (totalRead < TrailerSize)
                    {
                        int r = fs.Read(trailer, totalRead, TrailerSize - totalRead);
                        if (r <= 0) break;
                        totalRead += r;
                    }
                    if (totalRead != TrailerSize)
                    {
                        throw new EndOfStreamException("Failed to read portable payload trailer.");
                    }

                    string magic = Encoding.ASCII.GetString(trailer, 48, 8);
                    if (!string.Equals(magic, Magic, StringComparison.Ordinal))
                    {
                        throw new InvalidDataException("Missing or invalid portable payload header (expected TLRPACK1).");
                    }

                    payloadOffset = ReadInt64LE(trailer, 0);
                    payloadLength = ReadInt64LE(trailer, 8);
                    Buffer.BlockCopy(trailer, 16, expectedSha256, 0, 32);

                    if (payloadOffset <= 0 || payloadLength <= 0 || payloadOffset + payloadLength != fileLen - TrailerSize)
                    {
                        throw new InvalidDataException("Corrupted portable payload trailer bounds.");
                    }
                }

                string expectedHashHex = BytesToHex(expectedSha256);
                string cacheKey = expectedHashHex.Substring(0, 16);
                string envCache = Environment.GetEnvironmentVariable("TLR_CACHE_DIR");
                string cacheBase = !string.IsNullOrEmpty(envCache)
                    ? Path.GetFullPath(envCache.Trim())
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TikTokLiveRecorder", "runtime");
                string cacheDir = Path.Combine(cacheBase, "r-" + cacheKey);

                if (!IsCacheReady(cacheDir, expectedHashHex))
                {
                    EnsureExtracted(exePath, payloadOffset, payloadLength, expectedSha256, expectedHashHex, cacheBase, cacheDir);
                }

                string nodeExe = Path.Combine(cacheDir, "runtime", "node.exe");
                string appDir = Path.Combine(cacheDir, "app");
                string launcherJs = Path.Combine(appDir, "launcher.js");

                if (!File.Exists(nodeExe) || !File.Exists(launcherJs))
                {
                    throw new FileNotFoundException("Cached portable runtime is incomplete (missing node.exe or launcher.js).");
                }

                ProcessStartInfo psi = new ProcessStartInfo(nodeExe, BuildArguments(launcherJs, args));
                psi.WorkingDirectory = appDir;
                psi.UseShellExecute = false;

                string existingDataDir = Environment.GetEnvironmentVariable("TLR_DATA_DIR");
                if (string.IsNullOrEmpty(existingDataDir))
                {
                    psi.EnvironmentVariables["TLR_DATA_DIR"] = ResolvePortableDataDir(exeDir);
                }
                psi.EnvironmentVariables["TLR_PORTABLE_EXE"] = exePath;

                Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
                {
                    e.Cancel = true;
                };

                int exitCode;
                using (ChildProcessJob job = ChildProcessJob.TryCreate())
                using (Process proc = Process.Start(psi))
                {
                    if (proc == null)
                    {
                        throw new InvalidOperationException("Failed to start bundled Node.js runtime.");
                    }
                    if (job != null)
                    {
                        job.TryAssign(proc);
                    }
                    proc.WaitForExit();
                    exitCode = proc.ExitCode;
                }

                if (exitCode != 0)
                {
                    Console.Error.WriteLine();
                    Console.Error.WriteLine("TikTok LIVE Recorder exited with code " + exitCode + ".");
                    PauseIfInteractive();
                }

                return exitCode;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[portable] ERROR: " + ex.Message);
                PauseIfInteractive();
                return 1;
            }
        }
    }
}
