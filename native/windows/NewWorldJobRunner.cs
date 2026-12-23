using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

internal static class NewWorldJobRunner
{
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_NEW_PROCESS_GROUP = 0x00000200;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint HANDLE_FLAG_INHERIT = 0x00000001;
    private const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
    private const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
    private const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
    private const uint JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x00000400;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint INFINITE = 0xFFFFFFFF;
    private const int STD_INPUT_HANDLE = -10;
    private const int STD_OUTPUT_HANDLE = -11;
    private const int STD_ERROR_HANDLE = -12;
    private const int JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9;
    private const int ERROR_BROKEN_PIPE = 109;
    private const int ERROR_ALREADY_EXISTS = 183;
    private const int ICACLS_TIMEOUT_MS = 60000;
    private const int ICACLS_NO_MATCHING_ACL = 1332;
    private const int HRESULT_ERROR_ALREADY_EXISTS = unchecked((int)0x800700B7);
    private const int HRESULT_NOT_FOUND = unchecked((int)0x80070490);
    private const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
    private const uint SE_GROUP_ENABLED = 0x00000004;
    private const string DEFAULT_APP_CONTAINER_NAME = "NewWorld.Agent.Sandbox";
    private const string INTERNET_CLIENT_SID = "S-1-15-3-1";
    private const string PRIVATE_NETWORK_SID = "S-1-15-3-3";
    private const string ALL_APPLICATION_PACKAGES_SID = "S-1-15-2-1";
    private const int APP_CONTAINER_GRANT_CACHE_VERSION = 1;
    private const int SE_FILE_OBJECT = 1;
    private const uint DACL_SECURITY_INFORMATION = 0x00000004;
    private const int TRUSTEE_IS_SID = 0;
    private const int TRUSTEE_IS_UNKNOWN = 0;
    private const int GRANT_ACCESS = 1;
    private const uint OBJECT_INHERIT_ACE = 0x00000001;
    private const uint CONTAINER_INHERIT_ACE = 0x00000002;
    private const uint GENERIC_READ = 0x80000000;
    private const uint GENERIC_WRITE = 0x40000000;
    private const uint GENERIC_EXECUTE = 0x20000000;
    private const uint DELETE = 0x00010000;
    private const uint FILE_GENERIC_READ = 0x00120089;
    private const uint FILE_GENERIC_EXECUTE = 0x001200A0;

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

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_CAPABILITIES
    {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public uint CapabilityCount;
        public uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SID_AND_ATTRIBUTES
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct TRUSTEE
    {
        public IntPtr pMultipleTrustee;
        public int MultipleTrusteeOperation;
        public int TrusteeForm;
        public int TrusteeType;
        public IntPtr ptstrName;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct EXPLICIT_ACCESS
    {
        public uint grfAccessPermissions;
        public uint grfAccessMode;
        public uint grfInheritance;
        public TRUSTEE Trustee;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr hJob,
        int jobObjectInformationClass,
        IntPtr lpJobObjectInformation,
        uint cbJobObjectInformationLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(
        IntPtr hJob,
        int jobObjectInformationClass,
        IntPtr lpJobObjectInformation,
        uint cbJobObjectInformationLength,
        IntPtr lpReturnLength);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateProcessW")]
    private static extern bool CreateProcessEx(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFOEX lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int CreateAppContainerProfile(
        string pszAppContainerName,
        string pszDisplayName,
        string pszDescription,
        IntPtr pCapabilities,
        uint dwCapabilityCount,
        out IntPtr ppSidAppContainerSid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int DeriveAppContainerSidFromAppContainerName(
        string pszAppContainerName,
        out IntPtr ppSidAppContainerSid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int DeleteAppContainerProfile(string pszAppContainerName);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr stringSid);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ConvertStringSidToSid(string stringSid, out IntPtr sid);

    [DllImport("advapi32.dll")]
    private static extern IntPtr FreeSid(IntPtr sid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(
        IntPtr lpAttributeList,
        int dwAttributeCount,
        int dwFlags,
        ref IntPtr lpSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(
        IntPtr lpAttributeList,
        uint dwFlags,
        IntPtr attribute,
        IntPtr lpValue,
        UIntPtr cbSize,
        IntPtr lpPreviousValue,
        IntPtr lpReturnSize);

    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetNamedSecurityInfo(
        string pObjectName,
        int objectType,
        uint securityInfo,
        out IntPtr ppsidOwner,
        out IntPtr ppsidGroup,
        out IntPtr ppDacl,
        out IntPtr ppSacl,
        out IntPtr ppSecurityDescriptor);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern uint SetNamedSecurityInfo(
        string pObjectName,
        int objectType,
        uint securityInfo,
        IntPtr psidOwner,
        IntPtr psidGroup,
        IntPtr pDacl,
        IntPtr pSacl);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern uint SetEntriesInAcl(
        uint cCountOfExplicitEntries,
        EXPLICIT_ACCESS[] pListOfExplicitEntries,
        IntPtr oldAcl,
        out IntPtr newAcl);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetEffectiveRightsFromAcl(
        IntPtr pAcl,
        ref TRUSTEE pTrustee,
        out uint pAccessRights);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr hThread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    private sealed class Options
    {
        public int MemoryMb = 4096;
        public uint MaxProcesses = 64;
        public bool Probe;
        public bool PrepareAppContainer;
        public bool CleanupAppContainer;
        public bool PurgeAppContainers;
        public bool CleanupOrphanAppContainers;
        public bool AppContainer;
        public bool SkipAncestorGrants;
        public bool SkipExecutableAncestorGrants;
        public string AppContainerName = DEFAULT_APP_CONTAINER_NAME;
        public string Workspace = "";
        public bool NetworkAccess;
        public bool AllowAllAppPackages;
        public List<string> GrantPaths = new List<string>();
        public List<string> ReadOnlyGrantPaths = new List<string>();
        public string[] Command = new string[0];
    }

    public static int Main(string[] args)
    {
        try
        {
            Options options = ParseArgs(args);
            if (options.Probe)
            {
                return Probe(options);
            }
            if (options.PrepareAppContainer)
            {
                return PrepareAppContainerOnly(options);
            }
            if (options.CleanupAppContainer)
            {
                return CleanupAppContainer(options);
            }
            if (options.PurgeAppContainers)
            {
                return PurgeAppContainers();
            }
            if (options.CleanupOrphanAppContainers)
            {
                return CleanupOrphanAppContainers();
            }
            if (options.Command.Length == 0)
            {
                throw new ArgumentException("missing command after --");
            }
            return RunCommand(options);
        }
        catch (System.ComponentModel.Win32Exception ex)
        {
            Console.Error.WriteLine(
                "NW_JOB_ERROR code=" + ex.NativeErrorCode + " " + ex.Message);
            return 125;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("NW_JOB_ERROR " + ex.Message);
            return 125;
        }
    }

    private static Options ParseArgs(string[] args)
    {
        Options options = new Options();
        int index = 0;
        while (index < args.Length)
        {
            string arg = args[index];
            if (arg == "--")
            {
                index++;
                break;
            }
            if (arg == "--probe")
            {
                options.Probe = true;
                index++;
                continue;
            }
            if (arg == "--app-container")
            {
                options.AppContainer = true;
                index++;
                if (index < args.Length && !args[index].StartsWith("--"))
                {
                    string name = args[index].Trim();
                    if (name.Length == 0 || name.Length > 128)
                    {
                        throw new ArgumentException("--app-container name must be between 1 and 128 characters");
                    }
                    options.AppContainerName = name;
                    index++;
                }
                continue;
            }
            if (arg == "--prepare-app-container")
            {
                options.AppContainer = true;
                options.PrepareAppContainer = true;
                index++;
                continue;
            }
            if (arg == "--cleanup-app-container")
            {
                options.CleanupAppContainer = true;
                options.AppContainer = true;
                index++;
                if (index < args.Length && !args[index].StartsWith("--"))
                {
                    string name = args[index].Trim();
                    if (name.Length == 0 || name.Length > 128)
                    {
                        throw new ArgumentException(
                            "--cleanup-app-container name must be between 1 and 128 characters");
                    }
                    options.AppContainerName = name;
                    index++;
                }
                continue;
            }
            if (arg == "--purge-app-containers")
            {
                options.PurgeAppContainers = true;
                options.AppContainer = true;
                index++;
                continue;
            }
            if (arg == "--cleanup-orphan-app-containers")
            {
                options.CleanupOrphanAppContainers = true;
                options.AppContainer = true;
                index++;
                continue;
            }
            if (arg == "--workspace")
            {
                if (index + 1 >= args.Length) throw new ArgumentException("--workspace requires a value");
                string workspace = args[index + 1].Trim();
                if (workspace.Length == 0 || !Directory.Exists(workspace))
                {
                    throw new ArgumentException("--workspace must reference an existing directory");
                }
                options.Workspace = Path.GetFullPath(workspace);
                index += 2;
                continue;
            }
            if (arg == "--network")
            {
                options.NetworkAccess = true;
                index++;
                continue;
            }
            if (arg == "--allow-all-app-packages")
            {
                options.AllowAllAppPackages = true;
                index++;
                continue;
            }
            if (arg == "--grant-path")
            {
                if (index + 1 >= args.Length) throw new ArgumentException("--grant-path requires a value");
                string grantPath = args[index + 1].Trim();
                if (grantPath.Length == 0 || !Directory.Exists(grantPath))
                {
                    throw new ArgumentException("--grant-path must reference an existing directory");
                }
                options.GrantPaths.Add(Path.GetFullPath(grantPath));
                index += 2;
                continue;
            }
            if (arg == "--read-only-path")
            {
                if (index + 1 >= args.Length) throw new ArgumentException("--read-only-path requires a value");
                string readOnlyPath = args[index + 1].Trim();
                if (readOnlyPath.Length == 0 || !Directory.Exists(readOnlyPath))
                {
                    throw new ArgumentException("--read-only-path must reference an existing directory");
                }
                options.ReadOnlyGrantPaths.Add(Path.GetFullPath(readOnlyPath));
                index += 2;
                continue;
            }
            if (arg == "--skip-ancestor-grants")
            {
                options.SkipAncestorGrants = true;
                index++;
                continue;
            }
            if (arg == "--skip-executable-ancestor-grants")
            {
                options.SkipExecutableAncestorGrants = true;
                index++;
                continue;
            }
            if (arg == "--memory-mb")
            {
                if (index + 1 >= args.Length) throw new ArgumentException("--memory-mb requires a value");
                int value;
                if (!int.TryParse(args[index + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out value) || value < 64 || value > 32768)
                {
                    throw new ArgumentException("--memory-mb must be between 64 and 32768");
                }
                options.MemoryMb = value;
                index += 2;
                continue;
            }
            if (arg == "--processes")
            {
                if (index + 1 >= args.Length) throw new ArgumentException("--processes requires a value");
                uint value;
                if (!uint.TryParse(args[index + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out value) || value < 2 || value > 1024)
                {
                    throw new ArgumentException("--processes must be between 2 and 1024");
                }
                options.MaxProcesses = value;
                index += 2;
                continue;
            }
            throw new ArgumentException("unknown option before --: " + arg);
        }

        if (options.NetworkAccess && !options.AppContainer)
        {
            throw new ArgumentException("--network requires --app-container");
        }
        if (options.AllowAllAppPackages && !options.AppContainer)
        {
            throw new ArgumentException("--allow-all-app-packages requires --app-container");
        }
        if (options.ReadOnlyGrantPaths.Count > 0 && !options.AppContainer)
        {
            throw new ArgumentException("--read-only-path requires --app-container");
        }
        if (options.AppContainer && options.Workspace.Length == 0)
        {
            options.Workspace = Path.GetFullPath(Directory.GetCurrentDirectory());
        }
        if (options.CleanupAppContainer && options.Command.Length > 0)
        {
            throw new ArgumentException("--cleanup-app-container does not accept a command");
        }
        if (options.PurgeAppContainers && options.Command.Length > 0)
        {
            throw new ArgumentException("--purge-app-containers does not accept a command");
        }
        if (options.CleanupOrphanAppContainers && options.Command.Length > 0)
        {
            throw new ArgumentException("--cleanup-orphan-app-containers does not accept a command");
        }
        if (index < args.Length)
        {
            options.Command = new string[args.Length - index];
            Array.Copy(args, index, options.Command, 0, options.Command.Length);
        }
        return options;
    }

    private static JOBOBJECT_EXTENDED_LIMIT_INFORMATION BuildLimitInfo(Options options)
    {
        ulong memoryBytes = (ulong)options.MemoryMb * 1024UL * 1024UL;
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_PROCESS_MEMORY |
            JOB_OBJECT_LIMIT_JOB_MEMORY |
            JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
            JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION |
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        info.BasicLimitInformation.ActiveProcessLimit = options.MaxProcesses;
        info.ProcessMemoryLimit = new UIntPtr(memoryBytes);
        info.JobMemoryLimit = new UIntPtr(memoryBytes);
        return info;
    }

    private static void ApplyLimits(IntPtr job, Options options)
    {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = BuildLimitInfo(options);
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr pointer = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(info, pointer, false);
            if (!SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS, pointer, (uint)size))
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "SetInformationJobObject failed");
            }
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
        }
    }

    private sealed class AppContainerLaunchContext : IDisposable
    {
        public IntPtr AppContainerSid;
        public IntPtr CapabilitySid;
        public IntPtr PrivateNetworkSid;
        public IntPtr CapabilityArray;
        public IntPtr SecurityCapabilities;
        public IntPtr AttributeList;
        public string SidString = "";

        public void Dispose()
        {
            if (AttributeList != IntPtr.Zero)
            {
                DeleteProcThreadAttributeList(AttributeList);
                Marshal.FreeHGlobal(AttributeList);
                AttributeList = IntPtr.Zero;
            }
            if (SecurityCapabilities != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(SecurityCapabilities);
                SecurityCapabilities = IntPtr.Zero;
            }
            if (CapabilityArray != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(CapabilityArray);
                CapabilityArray = IntPtr.Zero;
            }
            if (CapabilitySid != IntPtr.Zero)
            {
                FreeSid(CapabilitySid);
                CapabilitySid = IntPtr.Zero;
            }
            if (PrivateNetworkSid != IntPtr.Zero)
            {
                FreeSid(PrivateNetworkSid);
                PrivateNetworkSid = IntPtr.Zero;
            }
            if (AppContainerSid != IntPtr.Zero)
            {
                FreeSid(AppContainerSid);
                AppContainerSid = IntPtr.Zero;
            }
        }
    }

    private sealed class GrantRequest
    {
        public string Path = "";
        public string SidString = "";
        public string Rights = "";
        public string Operation = "";
        public string CacheKey = "";
    }

    private sealed class RevokeResult
    {
        public int Revoked;
        public int Failed;
    }

    private static IntPtr EnsureAppContainerSid(string name)
    {
        if (name.Length > 50)
        {
            // userenv only reports a localized E_INVALIDARG (0x80070057) with
            // no context. Fail with an actionable message instead. Limit
            // measured on Win10 22H2: 50 chars passes, 51+ fails. The TS side
            // (deriveAppContainerName) caps generated names by construction;
            // this guard covers explicitly passed --app-container values.
            throw new InvalidOperationException(
                "AppContainer name exceeds the 50-character Windows limit (length=" +
                name.Length + "): " + name);
        }

        IntPtr createdSid;
        int hr = CreateAppContainerProfile(name, name, "New World isolated command execution", IntPtr.Zero, 0, out createdSid);
        if (hr == HRESULT_ERROR_ALREADY_EXISTS)
        {
            IntPtr existingSid;
            int deriveHr = DeriveAppContainerSidFromAppContainerName(name, out existingSid);
            if (deriveHr < 0)
            {
                throw Marshal.GetExceptionForHR(deriveHr);
            }
            return existingSid;
        }
        if (hr < 0)
        {
            throw Marshal.GetExceptionForHR(hr);
        }
        return createdSid;
    }

    private static void DebugLog(string message)
    {
        if (!String.Equals(
            Environment.GetEnvironmentVariable("NW_JOB_RUNNER_DEBUG"),
            "1",
            StringComparison.Ordinal))
        {
            return;
        }
        Console.Error.WriteLine(
            "NW_JOB_DEBUG " +
            DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture) +
            " " +
            message);
    }

    private static string SidToString(IntPtr sid)
    {
        IntPtr stringPointer;
        if (!ConvertSidToStringSid(sid, out stringPointer))
        {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "ConvertSidToStringSid failed");
        }
        try
        {
            return Marshal.PtrToStringUni(stringPointer);
        }
        finally
        {
            LocalFree(stringPointer);
        }
    }

    private static void ExecuteGrantBatch(List<GrantRequest> requests)
    {
        List<GrantRequest> applied = new List<GrantRequest>();
        try
        {
            foreach (GrantRequest request in requests)
            {
                Stopwatch grantTimer = Stopwatch.StartNew();
                DebugLog(
                    "grant-start path=" + request.Path +
                    " rights=" + request.Rights +
                    " sid=" + request.SidString);
                uint accessMask;
                uint inheritance;
                if (request.Rights == "(X)")
                {
                    accessMask = GENERIC_EXECUTE;
                    inheritance = 0;
                }
                else if (request.Rights == "(OI)(CI)RX")
                {
                    accessMask = GENERIC_READ | GENERIC_EXECUTE;
                    inheritance = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
                }
                else if (request.Rights == "(OI)(CI)M")
                {
                    accessMask = GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE | DELETE;
                    inheritance = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
                }
                else
                {
                    throw new InvalidOperationException(
                        "unsupported AppContainer grant rights: " + request.Rights);
                }
                GrantAccessNative(
                    request.Path,
                    request.SidString,
                    accessMask,
                    inheritance,
                    request.Operation);
                applied.Add(request);
                grantTimer.Stop();
                DebugLog(
                    "grant-done path=" + request.Path +
                    " elapsedMs=" + grantTimer.ElapsedMilliseconds);
            }
        }
        catch (Exception failure)
        {
            RollbackGrantBatch(applied, failure);
            throw;
        }
    }

    // A failed grant batch must not leave applied ACEs behind without cache
    // records: unmappable ACEs make later SetNamedSecurityInfo calls on the
    // same path fail with ERROR_NONE_MAPPED (1340). Roll back every applied
    // grant; when a revocation itself fails, keep that cache record, because
    // the record's contract is "this ACE currently exists". The caller holds
    // the grant cache mutex, so the cache rewrite below stays serialized.
    private static void RollbackGrantBatch(List<GrantRequest> applied, Exception failure)
    {
        List<GrantRequest> surviving = new List<GrantRequest>();
        int revoked = 0;
        foreach (GrantRequest request in applied)
        {
            // A vanished path has no ACE left to revoke; treat it as revoked.
            bool aceGone =
                !Directory.Exists(request.Path) && !File.Exists(request.Path);
            if (!aceGone)
            {
                aceGone = RevokeSidOnPath(request.Path, request.SidString);
            }
            if (aceGone)
            {
                revoked++;
            }
            else
            {
                surviving.Add(request);
            }
        }
        if (surviving.Count > 0)
        {
            StringBuilder cacheAppend = new StringBuilder();
            foreach (GrantRequest request in surviving)
            {
                cacheAppend.Append(request.CacheKey);
                cacheAppend.Append(Environment.NewLine);
            }
            try
            {
                File.AppendAllText(GrantCachePath(), cacheAppend.ToString());
            }
            catch (Exception cacheError)
            {
                DebugLog("grant-rollback cache append failed: " + cacheError.Message);
            }
        }
        DebugLog(
            "grant-rollback applied=" + applied.Count +
            " revoked=" + revoked +
            " surviving=" + surviving.Count +
            " failure=" + failure.Message);
    }

    // Remove every ACE for one SID on one path via icacls. Exit 1332 ("no
    // matching SID") counts as success: the desired end state already holds.
    private static bool RevokeSidOnPath(string path, string sidString)
    {
        bool revoked = false;
        string arguments =
            QuoteWindowsArgument(path) +
            " /remove:g " +
            QuoteWindowsArgument("*" + sidString) +
            " /Q /C";
        try
        {
            ProcessStartInfo startInfo = new ProcessStartInfo("icacls.exe", arguments);
            startInfo.UseShellExecute = false;
            startInfo.CreateNoWindow = true;
            using (Process process = Process.Start(startInfo))
            {
                if (process != null && process.WaitForExit(ICACLS_TIMEOUT_MS))
                {
                    // A cached grant may already be absent after a prior
                    // partial cleanup. icacls reports that as "no matching
                    // SID", which is the desired end state rather than an error.
                    revoked = process.ExitCode == 0 ||
                        process.ExitCode == ICACLS_NO_MATCHING_ACL;
                }
                else if (process != null)
                {
                    try { process.Kill(); } catch { }
                }
            }
        }
        catch
        {
            revoked = false;
        }
        return revoked;
    }

    private static void GrantAccessNative(
        string path,
        string sidString,
        uint accessMask,
        uint inheritance,
        string operation)
    {
        IntPtr appContainerSid;
        if (!ConvertStringSidToSid(sidString, out appContainerSid))
        {
            throw new System.ComponentModel.Win32Exception(
                Marshal.GetLastWin32Error(),
                "ConvertStringSidToSid failed");
        }
        IntPtr owner = IntPtr.Zero;
        IntPtr group = IntPtr.Zero;
        IntPtr dacl = IntPtr.Zero;
        IntPtr sacl = IntPtr.Zero;
        IntPtr securityDescriptor = IntPtr.Zero;
        IntPtr newDacl = IntPtr.Zero;
        try
        {
            uint result = GetNamedSecurityInfo(
                path,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                out owner,
                out group,
                out dacl,
                out sacl,
                out securityDescriptor);
            if (result != 0)
            {
                throw new System.ComponentModel.Win32Exception(
                    unchecked((int)result),
                    "GetNamedSecurityInfo failed");
            }

            EXPLICIT_ACCESS access = new EXPLICIT_ACCESS();
            access.grfAccessPermissions = accessMask;
            access.grfAccessMode = GRANT_ACCESS;
            access.grfInheritance = inheritance;
            access.Trustee.pMultipleTrustee = IntPtr.Zero;
            access.Trustee.MultipleTrusteeOperation = 0;
            access.Trustee.TrusteeForm = TRUSTEE_IS_SID;
            access.Trustee.TrusteeType = TRUSTEE_IS_UNKNOWN;
            access.Trustee.ptstrName = appContainerSid;

            result = SetEntriesInAcl(1, new EXPLICIT_ACCESS[] { access }, dacl, out newDacl);
            if (result != 0)
            {
                throw new System.ComponentModel.Win32Exception(
                    unchecked((int)result),
                    "SetEntriesInAcl failed while " + operation);
            }
            result = SetNamedSecurityInfo(
                path,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                IntPtr.Zero,
                IntPtr.Zero,
                newDacl,
                IntPtr.Zero);
            if (result != 0)
            {
                throw new System.ComponentModel.Win32Exception(
                    unchecked((int)result),
                    "SetNamedSecurityInfo failed while " + operation);
            }
        }
        finally
        {
            if (newDacl != IntPtr.Zero) LocalFree(newDacl);
            if (securityDescriptor != IntPtr.Zero) LocalFree(securityDescriptor);
            FreeSid(appContainerSid);
        }
    }

    private static string GrantCachePath()
    {
        string overridePath = Environment.GetEnvironmentVariable("NW_APPCONTAINER_CACHE");
        if (!String.IsNullOrWhiteSpace(overridePath))
        {
            string fullOverridePath = Path.GetFullPath(overridePath);
            string overrideDirectory = Path.GetDirectoryName(fullOverridePath);
            if (!String.IsNullOrEmpty(overrideDirectory))
            {
                Directory.CreateDirectory(overrideDirectory);
            }
            return fullOverridePath;
        }
        string root = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "NewWorld");
        Directory.CreateDirectory(root);
        return Path.Combine(root, "appcontainer-grants-v1.txt");
    }

    private static HashSet<string> LoadGrantCache()
    {
        HashSet<string> entries = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string cachePath = GrantCachePath();
        if (!File.Exists(cachePath)) return entries;
        foreach (string line in File.ReadAllLines(cachePath))
        {
            if (line.StartsWith("v=" + APP_CONTAINER_GRANT_CACHE_VERSION + "|", StringComparison.Ordinal))
            {
                entries.Add(line);
            }
        }
        return entries;
    }

    private static HashSet<string> LoadGrantCacheSids()
    {
        HashSet<string> sids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string cachePath = GrantCachePath();
        if (!File.Exists(cachePath)) return sids;
        foreach (string line in File.ReadAllLines(cachePath))
        {
            if (!line.StartsWith("v=" + APP_CONTAINER_GRANT_CACHE_VERSION + "|", StringComparison.Ordinal))
            {
                continue;
            }
            string sidString = CacheField(line, "sid");
            if (sidString.Length > 0)
            {
                sids.Add(sidString);
            }
        }
        return sids;
    }

    private static string GrantCacheKey(string sidString, string path, string rights)
    {
        return "v=" + APP_CONTAINER_GRANT_CACHE_VERSION +
            "|sid=" + sidString +
            "|rights=" + rights +
            "|path=" + Path.GetFullPath(path);
    }

    private static string GrantCacheMutexName()
    {
        using (SHA256 sha256 = SHA256.Create())
        {
            byte[] hash = sha256.ComputeHash(
                Encoding.UTF8.GetBytes(GrantCachePath().ToLowerInvariant()));
            StringBuilder hex = new StringBuilder(hash.Length * 2);
            foreach (byte value in hash)
            {
                hex.Append(value.ToString("x2", CultureInfo.InvariantCulture));
            }
            return @"Local\NewWorld.AppContainerGrantCache." + hex.ToString(0, 32);
        }
    }

    private static Mutex AcquireGrantCacheMutex()
    {
        Mutex mutex = new Mutex(false, GrantCacheMutexName());
        bool acquired = false;
        try
        {
            try
            {
                acquired = mutex.WaitOne(TimeSpan.FromSeconds(30));
            }
            catch (AbandonedMutexException)
            {
                acquired = true;
            }
            if (!acquired)
            {
                throw new TimeoutException("timed out waiting for the AppContainer grant cache lock");
            }
            return mutex;
        }
        catch
        {
            if (acquired) mutex.ReleaseMutex();
            mutex.Dispose();
            throw;
        }
    }

    private static void CollectGrant(
        HashSet<string> cache,
        string sidString,
        string path,
        string rights,
        string operation,
        List<GrantRequest> requests)
    {
        string key = GrantCacheKey(sidString, path, rights);
        if (cache.Contains(key)) return;
        foreach (GrantRequest existing in requests)
        {
            if (String.Equals(existing.CacheKey, key, StringComparison.OrdinalIgnoreCase)) return;
        }
        GrantRequest request = new GrantRequest();
        request.Path = Path.GetFullPath(path);
        request.SidString = sidString;
        request.Rights = rights;
        request.Operation = operation;
        request.CacheKey = key;
        requests.Add(request);
    }

    private static bool IsImplicitlyReadableSystemPath(string path)
    {
        string systemRoot = Environment.GetEnvironmentVariable("SystemRoot");
        if (String.IsNullOrWhiteSpace(systemRoot)) return false;
        string normalized = Path.GetFullPath(path);
        string normalizedRoot = Path.GetFullPath(systemRoot);
        return String.Equals(
            Path.GetPathRoot(normalized),
            Path.GetPathRoot(normalizedRoot),
            StringComparison.OrdinalIgnoreCase)
            && normalized.StartsWith(normalizedRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
    }

    private static bool HasAllApplicationPackagesReadExecute(string path)
    {
        IntPtr allPackagesSid;
        if (!ConvertStringSidToSid(ALL_APPLICATION_PACKAGES_SID, out allPackagesSid))
        {
            return false;
        }

        IntPtr owner = IntPtr.Zero;
        IntPtr group = IntPtr.Zero;
        IntPtr dacl = IntPtr.Zero;
        IntPtr sacl = IntPtr.Zero;
        IntPtr securityDescriptor = IntPtr.Zero;
        try
        {
            uint result = GetNamedSecurityInfo(
                path,
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                out owner,
                out group,
                out dacl,
                out sacl,
                out securityDescriptor);
            if (result != 0 || dacl == IntPtr.Zero)
            {
                return false;
            }

            TRUSTEE trustee = new TRUSTEE();
            trustee.TrusteeForm = TRUSTEE_IS_SID;
            trustee.TrusteeType = TRUSTEE_IS_UNKNOWN;
            trustee.ptstrName = allPackagesSid;

            uint rights;
            result = GetEffectiveRightsFromAcl(dacl, ref trustee, out rights);
            if (result != 0)
            {
                return false;
            }

            bool genericReadExecute =
                (rights & GENERIC_READ) == GENERIC_READ &&
                (rights & GENERIC_EXECUTE) == GENERIC_EXECUTE;
            bool fileReadExecute =
                (rights & FILE_GENERIC_READ) == FILE_GENERIC_READ &&
                (rights & FILE_GENERIC_EXECUTE) == FILE_GENERIC_EXECUTE;
            if (!genericReadExecute && !fileReadExecute)
            {
                return false;
            }

            DebugLog(
                "shared-runtime-access path=" + path +
                " rights=0x" + rights.ToString("X8", CultureInfo.InvariantCulture));
            return true;
        }
        finally
        {
            if (securityDescriptor != IntPtr.Zero) LocalFree(securityDescriptor);
            FreeSid(allPackagesSid);
        }
    }

    private static string ResolveExecutableRoot(string executableDirectory)
    {
        DirectoryInfo directory = new DirectoryInfo(executableDirectory);
        string leaf = directory.Name;
        bool nestedLayout =
            String.Equals(leaf, "bin", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(leaf, "cmd", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(leaf, "Scripts", StringComparison.OrdinalIgnoreCase);
        if (!nestedLayout || directory.Parent == null || directory.Parent.Parent == null)
        {
            return executableDirectory;
        }
        return directory.Parent.FullName;
    }

    private static void CollectAncestorTraverse(
        string path,
        string sidString,
        HashSet<string> cache,
        List<GrantRequest> requests)
    {
        DirectoryInfo current = Directory.GetParent(Path.GetFullPath(path));
        while (current != null)
        {
            if (current.Parent == null)
            {
                break;
            }
            CollectGrant(
                cache,
                sidString,
                current.FullName,
                "(X)",
                "granting ancestor traverse",
                requests);
            current = current.Parent;
        }
    }

    private static string ResolveExecutableFile(string command)
    {
        if (File.Exists(command))
        {
            return Path.GetFullPath(command);
        }
        if (Path.IsPathRooted(command))
        {
            return "";
        }

        string[] extensions = { "", ".exe", ".com" };
        string pathValue = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string rawDirectory in pathValue.Split(Path.PathSeparator))
        {
            string directory = rawDirectory.Trim().Trim('"');
            if (directory.Length == 0) continue;
            foreach (string extension in extensions)
            {
                string candidate = Path.Combine(directory, command + extension);
                if (File.Exists(candidate))
                {
                    return Path.GetFullPath(candidate);
                }
            }
        }
        return "";
    }

    private static AppContainerLaunchContext PrepareAppContainer(Options options)
    {
        AppContainerLaunchContext context = new AppContainerLaunchContext();
        try
        {
            DebugLog("prepare-start name=" + options.AppContainerName);
            context.AppContainerSid = EnsureAppContainerSid(options.AppContainerName);
            context.SidString = SidToString(context.AppContainerSid);
            DebugLog("profile-ready sid=" + context.SidString);
            Mutex grantCacheMutex = AcquireGrantCacheMutex();
            try
            {
                HashSet<string> grantCache = LoadGrantCache();
                List<GrantRequest> grants = new List<GrantRequest>();

                if (!options.SkipAncestorGrants)
                {
                    CollectAncestorTraverse(options.Workspace, context.SidString, grantCache, grants);
                }
                CollectGrant(
                    grantCache,
                    context.SidString,
                    options.Workspace,
                    "(OI)(CI)M",
                    "granting workspace access",
                    grants);
                foreach (string grantPath in options.GrantPaths)
                {
                    CollectGrant(
                        grantCache,
                        context.SidString,
                        grantPath,
                        "(OI)(CI)M",
                        "granting configured path access",
                        grants);
                }
                foreach (string readOnlyPath in options.ReadOnlyGrantPaths)
                {
                    if (!options.SkipAncestorGrants)
                    {
                        CollectAncestorTraverse(
                            readOnlyPath,
                            context.SidString,
                            grantCache,
                            grants);
                    }
                    CollectGrant(
                        grantCache,
                        context.SidString,
                        readOnlyPath,
                        "(OI)(CI)RX",
                        "granting read-only resource access",
                        grants);
                }

                string executable = options.Command.Length > 0
                    ? ResolveExecutableFile(options.Command[0])
                    : "";
                if (executable.Length > 0)
                {
                    string executableDirectory = Path.GetDirectoryName(executable);
                    if (!String.IsNullOrEmpty(executableDirectory))
                    {
                        // AppContainer already has implicit access to the
                        // Windows system tree. Granting ACLs there is both
                        // unnecessary and fails under protected directories.
                        // Other executable locations still need a read grant,
                        // plus traverse rights to reach the real launch target.
                        if (!IsImplicitlyReadableSystemPath(executableDirectory))
                        {
                            string executableRoot = ResolveExecutableRoot(executableDirectory);
                            bool sharedRuntimeAccess =
                                HasAllApplicationPackagesReadExecute(executableRoot) &&
                                HasAllApplicationPackagesReadExecute(executable);
                            if (sharedRuntimeAccess)
                            {
                                DebugLog("shared-runtime-grant-skipped path=" + executableRoot);
                            }
                            else
                            {
                                if (!options.SkipExecutableAncestorGrants)
                                {
                                    CollectAncestorTraverse(
                                        executableRoot,
                                        context.SidString,
                                        grantCache,
                                        grants);
                                }
                                CollectGrant(
                                    grantCache,
                                    options.AllowAllAppPackages
                                        ? ALL_APPLICATION_PACKAGES_SID
                                        : context.SidString,
                                    executableRoot,
                                    "(OI)(CI)RX",
                                    "granting executable access",
                                    grants);
                            }
                        }
                    }
                }

                if (grants.Count > 0)
                {
                    DebugLog("grants-start count=" + grants.Count);
                    ExecuteGrantBatch(grants);
                    DebugLog("grants-done");
                    StringBuilder cacheAppend = new StringBuilder();
                    foreach (GrantRequest request in grants)
                    {
                        cacheAppend.Append(request.CacheKey);
                        cacheAppend.Append(Environment.NewLine);
                    }
                    File.AppendAllText(GrantCachePath(), cacheAppend.ToString());
                }
            }
            finally
            {
                grantCacheMutex.ReleaseMutex();
                grantCacheMutex.Dispose();
            }

            if (options.NetworkAccess)
            {
                if (!ConvertStringSidToSid(INTERNET_CLIENT_SID, out context.CapabilitySid))
                {
                    throw new System.ComponentModel.Win32Exception(
                        Marshal.GetLastWin32Error(),
                        "ConvertStringSidToSid failed for internetClient");
                }
                if (!ConvertStringSidToSid(PRIVATE_NETWORK_SID, out context.PrivateNetworkSid))
                {
                    throw new System.ComponentModel.Win32Exception(
                        Marshal.GetLastWin32Error(),
                        "ConvertStringSidToSid failed for privateNetworkClientServer");
                }
                int capabilitySize = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
                context.CapabilityArray = Marshal.AllocHGlobal(capabilitySize * 2);
                SID_AND_ATTRIBUTES internet = new SID_AND_ATTRIBUTES();
                internet.Sid = context.CapabilitySid;
                internet.Attributes = SE_GROUP_ENABLED;
                Marshal.StructureToPtr(internet, context.CapabilityArray, false);
                SID_AND_ATTRIBUTES privateNetwork = new SID_AND_ATTRIBUTES();
                privateNetwork.Sid = context.PrivateNetworkSid;
                privateNetwork.Attributes = SE_GROUP_ENABLED;
                Marshal.StructureToPtr(
                    privateNetwork,
                    IntPtr.Add(context.CapabilityArray, capabilitySize),
                    false);
            }

            SECURITY_CAPABILITIES security = new SECURITY_CAPABILITIES();
            security.AppContainerSid = context.AppContainerSid;
            security.Capabilities = context.CapabilityArray;
            security.CapabilityCount = options.NetworkAccess ? 2u : 0u;
            context.SecurityCapabilities = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
            Marshal.StructureToPtr(security, context.SecurityCapabilities, false);

            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            context.AttributeList = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(context.AttributeList, 1, 0, ref size))
            {
                throw new System.ComponentModel.Win32Exception(
                    Marshal.GetLastWin32Error(),
                    "InitializeProcThreadAttributeList failed");
            }
            if (!UpdateProcThreadAttribute(
                context.AttributeList,
                0,
                new IntPtr(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES),
                context.SecurityCapabilities,
                new UIntPtr((uint)Marshal.SizeOf(typeof(SECURITY_CAPABILITIES))),
                IntPtr.Zero,
                IntPtr.Zero))
            {
                throw new System.ComponentModel.Win32Exception(
                    Marshal.GetLastWin32Error(),
                    "UpdateProcThreadAttribute(SECURITY_CAPABILITIES) failed");
            }
            DebugLog("attribute-list-ready network=" + (options.NetworkAccess ? "1" : "0"));
            return context;
        }
        catch
        {
            context.Dispose();
            throw;
        }
    }

    private static int Probe(Options options)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject failed");
        }
        try
        {
            ApplyLimits(job, options);
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr pointer = Marshal.AllocHGlobal(size);
            try
            {
                if (!QueryInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS, pointer, (uint)size, IntPtr.Zero))
                {
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "QueryInformationJobObject failed");
                }
                info = (JOBOBJECT_EXTENDED_LIMIT_INFORMATION)Marshal.PtrToStructure(
                    pointer,
                    typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            }
            finally
            {
                Marshal.FreeHGlobal(pointer);
            }

            Console.Out.WriteLine(
                string.Format(
                    CultureInfo.InvariantCulture,
                    "NW_JOB_PROBE v=1 flags={0} memoryMb={1} jobMemoryMb={2} processes={3} killOnClose={4}",
                    info.BasicLimitInformation.LimitFlags,
                    options.MemoryMb,
                    info.JobMemoryLimit.ToUInt64() / 1024UL / 1024UL,
                    info.BasicLimitInformation.ActiveProcessLimit,
                    (info.BasicLimitInformation.LimitFlags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) != 0 ? "1" : "0"));

            if (options.AppContainer)
            {
                IntPtr appContainerSid = EnsureAppContainerSid(options.AppContainerName);
                try
                {
                    Console.Out.WriteLine(
                        "NW_APP_CONTAINER_PROBE v=1 appContainer=1 sid=" +
                        SidToString(appContainerSid) +
                        " network=" + (options.NetworkAccess ? "1" : "0"));
                }
                finally
                {
                    FreeSid(appContainerSid);
                }
            }
            return 0;
        }
        finally
        {
            CloseHandle(job);
        }
    }

    private static int PrepareAppContainerOnly(Options options)
    {
        using (AppContainerLaunchContext context = PrepareAppContainer(options))
        {
            Console.Out.WriteLine(
                "NW_APP_CONTAINER_PREPARED v=1 sid=" +
                context.SidString +
                " workspace=" +
                options.Workspace);
            return 0;
        }
    }

    private static int CleanupAppContainer(Options options)
    {
        // inc-434: trust the registry, not userenv return codes. On containerized
        // agent hosts DeleteAppContainerProfile is a no-op for some registration
        // locations (it returns S_OK but the Storage key survives), so a delete
        // result is only meaningful after re-checking the registry. The pre-check
        // below uses the same enumeration shape as CollectNewWorldProfileNames.
        bool registered = IsNewWorldProfileKeyRegistered(options.AppContainerName);

        // SID derivation only feeds ACL revocation. Failing to derive (container
        // view differences, a Storage key without Mappings) must not block the
        // delete path; revoked then honestly stays 0.
        string sidString = null;
        IntPtr sid;
        int deriveHr = DeriveAppContainerSidFromAppContainerName(
            options.AppContainerName,
            out sid);
        if (deriveHr == HRESULT_NOT_FOUND)
        {
            // No SID to revoke; continue to delete + registry re-check.
        }
        else if (deriveHr < 0)
        {
            throw Marshal.GetExceptionForHR(deriveHr);
        }
        else
        {
            try
            {
                sidString = SidToString(sid);
            }
            finally
            {
                FreeSid(sid);
            }
        }

        RevokeResult revoke = new RevokeResult();
        if (sidString != null)
        {
            Mutex grantCacheMutex = AcquireGrantCacheMutex();
            try
            {
                HashSet<string> targetSids = new HashSet<string>(
                    StringComparer.OrdinalIgnoreCase);
                targetSids.Add(sidString);
                revoke = RevokeGrantCacheEntries(targetSids, false);
            }
            finally
            {
                grantCacheMutex.ReleaseMutex();
                grantCacheMutex.Dispose();
            }
        }

        if (revoke.Failed > 0)
        {
            Console.Out.WriteLine(
                "NW_APP_CONTAINER_CLEANUP v=1 name=" +
                options.AppContainerName +
                " profile=partial revoked=" +
                revoke.Revoked.ToString(CultureInfo.InvariantCulture) +
                " failed=" +
                revoke.Failed.ToString(CultureInfo.InvariantCulture));
            return 0;
        }

        if (!registered)
        {
            // The key was never registered (or is already gone): report missing,
            // which is neither deleted nor an error.
            Console.Out.WriteLine(
                "NW_APP_CONTAINER_CLEANUP v=1 name=" +
                options.AppContainerName +
                " profile=missing revoked=" +
                revoke.Revoked.ToString(CultureInfo.InvariantCulture) +
                " failed=0");
            return 0;
        }

        int deleteHr = DeleteAppContainerProfile(options.AppContainerName);
        if (deleteHr < 0 && deleteHr != HRESULT_NOT_FOUND)
        {
            throw Marshal.GetExceptionForHR(deleteHr);
        }

        // Post-delete verify: only a vanished key counts as deleted (verified=1).
        // A key that survives the delete call is a silent failure (the container
        // no-op and friends) and is reported as stale (verified=0); the TS parser
        // must never count verified=0 as a deletion.
        bool stillRegistered =
            IsNewWorldProfileKeyRegistered(options.AppContainerName);
        Console.Out.WriteLine(
            "NW_APP_CONTAINER_CLEANUP v=1 name=" +
            options.AppContainerName +
            " profile=" + (stillRegistered ? "stale" : "deleted") +
            " verified=" + (stillRegistered ? "0" : "1") +
            " revoked=" + revoke.Revoked.ToString(CultureInfo.InvariantCulture) +
            " failed=0");
        return 0;
    }

    private static int PurgeAppContainers()
    {
        RevokeResult revoke;
        Mutex grantCacheMutex = AcquireGrantCacheMutex();
        try
        {
            revoke = RevokeGrantCacheEntries(
                new HashSet<string>(StringComparer.OrdinalIgnoreCase),
                true);
        }
        finally
        {
            grantCacheMutex.ReleaseMutex();
            grantCacheMutex.Dispose();
        }

        if (revoke.Failed > 0)
        {
            // Same row shape as the success path so parsers see one format;
            // failed>0 already makes the TS side fail-closed.
            Console.Out.WriteLine(
                "NW_APP_CONTAINER_PURGE v=1 profiles=0 deleted=0 missing=0 stale=0 mappings=0 revoked=" +
                revoke.Revoked.ToString(CultureInfo.InvariantCulture) +
                " failed=" +
                revoke.Failed.ToString(CultureInfo.InvariantCulture));
            return 0;
        }

        // inc-434: sweep Mappings-only residue before enumerating profiles.
        // Earlier rounds (or partial deletions outside this runner) can leave
        // Mappings subkeys whose DisplayName points at a Storage key that is
        // already gone; enumeration surfaces those as missing= candidates on
        // every purge. Sweeping first makes the enumeration start from clean
        // metadata. Live profiles are protected: an entry is only removed
        // when its Storage registration is confirmed absent (the same
        // registry-truth primitive the delete loop uses). A verified
        // DeleteAppContainerProfile does clean up its own Mappings entry
        // (probe: synthetic purge-e2e profiles left zero residue), so this
        // sweep targets older leftovers, not the deletes performed below.
        int mappingsSwept = SweepNewWorldMappingResidue(
            @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings",
            0);

        int deleted = 0;
        int missing = 0;
        int stale = 0;
        foreach (string name in EnumerateNewWorldProfiles())
        {
            // Pre-check against the registry truth (same shape as
            // CollectNewWorldProfileNames). Candidates come from the Storage
            // walk plus Mappings DisplayNames, and races can move between
            // the two, so a key may already be gone: report missing instead
            // of pretending a delete happened.
            if (!IsNewWorldProfileKeyRegistered(name))
            {
                missing++;
                continue;
            }

            DeleteAppContainerProfile(name);

            // Post-delete verify: the key must be gone for this to count as
            // deleted. On containerized hosts the delete call can return
            // success without touching the key; that outcome is stale.
            if (IsNewWorldProfileKeyRegistered(name))
            {
                stale++;
            }
            else
            {
                deleted++;
            }
        }

        // profiles= stays the verified-deleted count so parsers that only read
        // it keep seeing honest numbers; deleted/missing/stale make the three
        // outcomes explicit for the TS side (same contract as the orphan
        // cleanup summary).
        Console.Out.WriteLine(
            "NW_APP_CONTAINER_PURGE v=1 profiles=" +
            deleted.ToString(CultureInfo.InvariantCulture) +
            " deleted=" +
            deleted.ToString(CultureInfo.InvariantCulture) +
            " missing=" +
            missing.ToString(CultureInfo.InvariantCulture) +
            " stale=" +
            stale.ToString(CultureInfo.InvariantCulture) +
            " mappings=" +
            mappingsSwept.ToString(CultureInfo.InvariantCulture) +
            " revoked=" +
            revoke.Revoked.ToString(CultureInfo.InvariantCulture) +
            " failed=0");
        return 0;
    }

    private static int CleanupOrphanAppContainers()
    {
        HashSet<string> profileNames = EnumerateNewWorldProfiles();
        HashSet<string> recordedSids = LoadGrantCacheSids();

        HashSet<string> staleSids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        List<string> staleProfiles = new List<string>();
        int kept = 0;
        foreach (string name in profileNames)
        {
            int ownerPid;
            long ownerStartedAt;
            if (!TryParseOwnerToken(name, out ownerPid, out ownerStartedAt))
            {
                // Legacy or explicitly named profiles have no verifiable owner.
                // Keep them to avoid disrupting a concurrent older instance.
                kept++;
                continue;
            }
            if (IsOwnerProcessAlive(ownerPid, ownerStartedAt))
            {
                kept++;
                continue;
            }

            IntPtr sid;
            int deriveHr = DeriveAppContainerSidFromAppContainerName(name, out sid);
            if (deriveHr < 0)
            {
                // Already gone or unreadable: nothing to account for.
                kept++;
                continue;
            }
            string sidString;
            try
            {
                sidString = SidToString(sid);
            }
            finally
            {
                FreeSid(sid);
            }
            if (!recordedSids.Contains(sidString))
            {
                // Cache-scoped: a dead profile whose grants are not recorded
                // in the active cache may still own ACEs this process cannot
                // see (isolated test caches, crash windows). Deleting it
                // would orphan those ACEs and poison later grants on the same
                // paths with ERROR_NONE_MAPPED (1340). Keeping the profile
                // keeps its SID mappable, which is the safe direction.
                kept++;
                continue;
            }
            staleSids.Add(sidString);
            staleProfiles.Add(name);
        }

        RevokeResult revoke;
        Mutex grantCacheMutex = AcquireGrantCacheMutex();
        try
        {
            revoke = RevokeGrantCacheEntries(staleSids, false);
        }
        finally
        {
            grantCacheMutex.ReleaseMutex();
            grantCacheMutex.Dispose();
        }

        int deleted = 0;
        int missing = 0;
        int stale = 0;
        if (revoke.Failed == 0)
        {
            foreach (string name in staleProfiles)
            {
                // Pre-check against the registry truth (same shape as
                // CollectNewWorldProfileNames). Candidates come from the Storage
                // walk plus Mappings DisplayNames, and races can move between
                // the two, so a key may already be gone: report missing instead
                // of pretending a delete happened.
                if (!IsNewWorldProfileKeyRegistered(name))
                {
                    missing++;
                    continue;
                }

                DeleteAppContainerProfile(name);

                // Post-delete verify: the key must be gone for this to count as
                // deleted. On containerized hosts the delete call can return
                // success without touching the key; that outcome is stale.
                if (IsNewWorldProfileKeyRegistered(name))
                {
                    stale++;
                }
                else
                {
                    deleted++;
                }
            }
        }
        else
        {
            kept += staleProfiles.Count;
        }

        // profiles= stays the verified-deleted count so parsers that only read
        // it keep seeing honest numbers; deleted/missing/stale make the three
        // outcomes explicit for the TS side.
        Console.Out.WriteLine(
            "NW_APP_CONTAINER_ORPHAN_CLEANUP v=1 profiles=" +
            deleted.ToString(CultureInfo.InvariantCulture) +
            " deleted=" +
            deleted.ToString(CultureInfo.InvariantCulture) +
            " missing=" +
            missing.ToString(CultureInfo.InvariantCulture) +
            " stale=" +
            stale.ToString(CultureInfo.InvariantCulture) +
            " revoked=" +
            revoke.Revoked.ToString(CultureInfo.InvariantCulture) +
            " kept=" +
            kept.ToString(CultureInfo.InvariantCulture) +
            " failed=" +
            revoke.Failed.ToString(CultureInfo.InvariantCulture));
        return 0;
    }

    private static HashSet<string> EnumerateNewWorldProfiles()
    {
        HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string[] storageKeys =
        {
            @"Software\Microsoft\Windows\CurrentVersion\AppContainer\Storage",
            @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Storage",
        };
        foreach (string storageKey in storageKeys)
        {
            using (Microsoft.Win32.RegistryKey key =
                Microsoft.Win32.Registry.CurrentUser.OpenSubKey(storageKey))
            {
                if (key == null) continue;
                CollectNewWorldProfileNames(key, names, 0);
            }
        }

        string mappingsKey =
            @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Mappings";
        using (Microsoft.Win32.RegistryKey mappings =
            Microsoft.Win32.Registry.CurrentUser.OpenSubKey(mappingsKey))
        {
            if (mappings != null)
            {
                foreach (string sid in mappings.GetSubKeyNames())
                {
                    using (Microsoft.Win32.RegistryKey mapping = mappings.OpenSubKey(sid))
                    {
                        if (mapping == null) continue;
                        string displayName = mapping.GetValue("DisplayName") as string;
                        if (!String.IsNullOrWhiteSpace(displayName) &&
                            displayName.StartsWith("NewWorld.", StringComparison.OrdinalIgnoreCase))
                        {
                            names.Add(displayName);
                        }
                    }
                }
            }
        }
        return names;
    }

    // inc-434: bounded-depth sweep for Mappings-only residue. A Mappings
    // subkey counts as residue when its DisplayName points at a NewWorld
    // profile whose Storage key is already gone; such entries re-appear as
    // missing= candidates on every purge because enumeration reads Mappings
    // DisplayNames. Live profiles' mappings are never touched: the
    // IsNewWorldProfileKeyRegistered gate only removes entries whose Storage
    // registration is confirmed absent. Mappings nests profile entries under
    // <sid>\Children (mirroring the Storage walk), so the sweep recurses
    // with the same bounded depth as container scans.
    private const int MappingSweepMaxDepth = 8;

    private static int SweepNewWorldMappingResidue(string parentPath, int depth)
    {
        int deleted = 0;
        // The writable handle is required: DeleteSubKeyTree against a
        // read-only parent fails with an access-denied exception (inc-434
        // purge e2e run 1). Unopenable levels stay a silent skip (return 0).
        using (Microsoft.Win32.RegistryKey parent =
            Microsoft.Win32.Registry.CurrentUser.OpenSubKey(parentPath, true))
        {
            if (parent == null) return 0;
            string[] subKeyNames;
            try
            {
                subKeyNames = parent.GetSubKeyNames();
            }
            catch (UnauthorizedAccessException)
            {
                return 0;
            }
            catch (System.Security.SecurityException)
            {
                return 0;
            }
            foreach (string sid in subKeyNames)
            {
                using (Microsoft.Win32.RegistryKey mapping = parent.OpenSubKey(sid))
                {
                    if (mapping == null) continue;
                    string displayName = mapping.GetValue("DisplayName") as string;
                    if (!String.IsNullOrWhiteSpace(displayName) &&
                        displayName.StartsWith("NewWorld.", StringComparison.OrdinalIgnoreCase) &&
                        !IsNewWorldProfileKeyRegistered(displayName))
                    {
                        parent.DeleteSubKeyTree(sid);
                        deleted++;
                        continue;
                    }
                }
                if (depth < MappingSweepMaxDepth)
                {
                    deleted += SweepNewWorldMappingResidue(
                        parentPath + "\\" + sid + "\\Children", depth + 1);
                }
            }
        }
        return deleted;
    }

    // Profiles created by a process that itself runs inside an AppContainer
    // register under Storage\<parent>\Children\<name> instead of the Storage
    // root (observed on containerized agent hosts, e.g. openai.codex_*).
    // A bounded-depth walk keeps the orphan reaper effective in those
    // contexts; production creates profiles at the direct level, where the
    // scan result is unchanged.
    private const int MaxContainerScanDepth = 8;

    private static void CollectNewWorldProfileNames(
        Microsoft.Win32.RegistryKey parent,
        HashSet<string> names,
        int depth)
    {
        string[] subKeyNames;
        try
        {
            subKeyNames = parent.GetSubKeyNames();
        }
        catch (UnauthorizedAccessException)
        {
            return;
        }
        catch (System.Security.SecurityException)
        {
            return;
        }
        foreach (string name in subKeyNames)
        {
            if (name.StartsWith("newworld.", StringComparison.OrdinalIgnoreCase))
            {
                names.Add(name);
            }
        }
        if (depth >= MaxContainerScanDepth) return;
        foreach (string sub in subKeyNames)
        {
            try
            {
                using (Microsoft.Win32.RegistryKey subKey = parent.OpenSubKey(sub))
                {
                    if (subKey == null) continue;
                    using (Microsoft.Win32.RegistryKey children = subKey.OpenSubKey("Children"))
                    {
                        if (children == null) continue;
                        CollectNewWorldProfileNames(children, names, depth + 1);
                    }
                }
            }
            catch (UnauthorizedAccessException)
            {
                // Unreadable sibling containers never block the sweep.
            }
            catch (System.Security.SecurityException)
            {
                // Unreadable sibling containers never block the sweep.
            }
        }
    }

    // inc-434: registry truth check shared by the cleanup pre-check and the
    // post-delete verify. Enumeration shape matches CollectNewWorldProfileNames
    // exactly: both Storage roots, direct subkeys plus bounded-depth Children
    // nesting. Why not trust userenv return codes: on containerized agent hosts
    // DeleteAppContainerProfile is a no-op for some registration locations
    // (S_OK but the key survives) and even reports success for garbage names,
    // so only the registry can separate "really deleted" from "silently failed".
    private static bool IsNewWorldProfileKeyRegistered(string name)
    {
        if (String.IsNullOrEmpty(name)) return false;
        string[] storageKeys =
        {
            @"Software\Microsoft\Windows\CurrentVersion\AppContainer\Storage",
            @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppContainer\Storage",
        };
        foreach (string storageKey in storageKeys)
        {
            using (Microsoft.Win32.RegistryKey key =
                Microsoft.Win32.Registry.CurrentUser.OpenSubKey(storageKey))
            {
                if (key == null) continue;
                if (ContainsNewWorldProfileKey(key, name, 0)) return true;
            }
        }
        return false;
    }

    private static bool ContainsNewWorldProfileKey(
        Microsoft.Win32.RegistryKey parent,
        string name,
        int depth)
    {
        try
        {
            using (Microsoft.Win32.RegistryKey direct = parent.OpenSubKey(name))
            {
                if (direct != null) return true;
            }
        }
        catch (UnauthorizedAccessException)
        {
            // An unreadable level proves neither presence nor absence; keep walking.
        }
        catch (System.Security.SecurityException)
        {
        }
        if (depth >= MaxContainerScanDepth) return false;
        string[] subKeyNames;
        try
        {
            subKeyNames = parent.GetSubKeyNames();
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
        catch (System.Security.SecurityException)
        {
            return false;
        }
        foreach (string sub in subKeyNames)
        {
            try
            {
                using (Microsoft.Win32.RegistryKey subKey = parent.OpenSubKey(sub))
                {
                    if (subKey == null) continue;
                    using (Microsoft.Win32.RegistryKey children = subKey.OpenSubKey("Children"))
                    {
                        if (children == null) continue;
                        if (ContainsNewWorldProfileKey(children, name, depth + 1))
                        {
                            return true;
                        }
                    }
                }
            }
            catch (UnauthorizedAccessException)
            {
                // Unreadable sibling containers never block the sweep.
            }
            catch (System.Security.SecurityException)
            {
                // Unreadable sibling containers never block the sweep.
            }
        }
        return false;
    }

    private static bool TryParseOwnerToken(string name, out int ownerPid, out long ownerStartedAt)
    {
        ownerPid = -1;
        ownerStartedAt = -1;
        string[] parts = name.Split('.');
        if (parts.Length < 5) return false;
        string pidText = parts[parts.Length - 2];
        string startedText = parts[parts.Length - 1];
        long pid;
        long started;
        if (!TryParseBase36(pidText, out pid) || pid <= 0 || pid > Int32.MaxValue) return false;
        if (!TryParseBase36(startedText, out started) || started <= 0) return false;
        ownerPid = (int)pid;
        ownerStartedAt = started;
        return true;
    }

    private static bool TryParseBase36(string text, out long value)
    {
        value = 0;
        if (String.IsNullOrEmpty(text)) return false;
        foreach (char raw in text)
        {
            char c = Char.ToLowerInvariant(raw);
            int digit;
            if (c >= '0' && c <= '9') digit = c - '0';
            else if (c >= 'a' && c <= 'z') digit = c - 'a' + 10;
            else return false;
            if (value > (Int64.MaxValue - digit) / 36) return false;
            value = value * 36 + digit;
        }
        return true;
    }

    private static bool IsOwnerProcessAlive(int ownerPid, long ownerStartedAt)
    {
        try
        {
            using (Process process = Process.GetProcessById(ownerPid))
            {
                if (process.HasExited) return false;
                DateTime epoch = new DateTime(
                    1970,
                    1,
                    1,
                    0,
                    0,
                    0,
                    DateTimeKind.Utc);
                double actualStartedAt =
                    process.StartTime.ToUniversalTime().Subtract(epoch).TotalMilliseconds;
                // Date.now() - process.uptime() is a close approximation of the
                // owner creation time. Keep a small tolerance for clock and
                // uptime quantization, while rejecting reused PIDs.
                return Math.Abs(actualStartedAt - ownerStartedAt) <= 5000;
            }
        }
        catch (ArgumentException)
        {
            return false;
        }
        catch
        {
            // Access errors must preserve the profile rather than risk deleting
            // a profile that belongs to a live concurrent instance.
            return true;
        }
    }

    private static string CacheField(string line, string field)
    {
        string marker = "|" + field + "=";
        int start = line.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (start < 0) return "";
        start += marker.Length;
        int end = line.IndexOf('|', start);
        return end < 0 ? line.Substring(start) : line.Substring(start, end - start);
    }

    private static RevokeResult RevokeGrantCacheEntries(
        HashSet<string> targetSids,
        bool purgeAll)
    {
        RevokeResult result = new RevokeResult();
        string cachePath = GrantCachePath();
        if (!File.Exists(cachePath)) return result;

        List<string> keep = new List<string>();
        List<string> pending = new List<string>();
        Dictionary<string, HashSet<string>> revoke =
            new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
        foreach (string line in File.ReadAllLines(cachePath))
        {
            if (String.IsNullOrWhiteSpace(line))
            {
                continue;
            }
            string sidString = CacheField(line, "sid");
            string path = CacheField(line, "path");
            bool matches = purgeAll || targetSids.Contains(sidString);
            if (!matches)
            {
                keep.Add(line);
                continue;
            }
            if (sidString.Length == 0 || path.Length == 0)
            {
                // Unknown cache shapes must not be silently forgotten.
                keep.Add(line);
                continue;
            }
            pending.Add(line);
            if (!revoke.ContainsKey(path))
            {
                revoke[path] = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            }
            revoke[path].Add(sidString);
        }

        HashSet<string> failed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (KeyValuePair<string, HashSet<string>> entry in revoke)
        {
            if (!Directory.Exists(entry.Key) && !File.Exists(entry.Key)) continue;
            foreach (string sidString in entry.Value)
            {
                bool revoked = RevokeSidOnPath(entry.Key, sidString);

                if (revoked)
                {
                    result.Revoked++;
                }
                else
                {
                    result.Failed++;
                    failed.Add(entry.Key + "\0" + sidString);
                }
            }
        }

        foreach (string line in pending)
        {
            string path = CacheField(line, "path");
            string sidString = CacheField(line, "sid");
            if (failed.Contains(path + "\0" + sidString))
            {
                keep.Add(line);
            }
        }

        if (keep.Count == 0)
        {
            File.Delete(cachePath);
        }
        else
        {
            File.WriteAllLines(cachePath, keep);
        }
        return result;
    }

    private static int RunCommand(Options options)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObject failed");
        }

        PROCESS_INFORMATION processInfo = new PROCESS_INFORMATION();
        try
        {
            ApplyLimits(job, options);
            STARTUPINFO startupInfo = new STARTUPINFO();
            startupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            startupInfo.dwFlags = (int)STARTF_USESTDHANDLES;
            startupInfo.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
            startupInfo.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
            startupInfo.hStdError = GetStdHandle(STD_ERROR_HANDLE);
            SetHandleInformation(startupInfo.hStdInput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
            SetHandleInformation(startupInfo.hStdOutput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
            SetHandleInformation(startupInfo.hStdError, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);

            StringBuilder commandLine = new StringBuilder(BuildCommandLine(options.Command));
            bool created;
            if (options.AppContainer)
            {
                DebugLog("create-process-start app-container=1");
                using (AppContainerLaunchContext appContainer = PrepareAppContainer(options))
                {
                    STARTUPINFOEX startupInfoEx = new STARTUPINFOEX();
                    startupInfoEx.StartupInfo = startupInfo;
                    startupInfoEx.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
                    startupInfoEx.lpAttributeList = appContainer.AttributeList;
                    created = CreateProcessEx(
                        null,
                        commandLine,
                        IntPtr.Zero,
                        IntPtr.Zero,
                        true,
                        CREATE_SUSPENDED |
                            CREATE_NEW_PROCESS_GROUP |
                            CREATE_NO_WINDOW |
                            EXTENDED_STARTUPINFO_PRESENT,
                        IntPtr.Zero,
                        options.Workspace,
                        ref startupInfoEx,
                        out processInfo);
                }
            }
            else
            {
                DebugLog("create-process-start app-container=0");
                created = CreateProcess(
                    null,
                    commandLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    true,
                    CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW,
                    IntPtr.Zero,
                    null,
                    ref startupInfo,
                    out processInfo);
            }
            if (!created)
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "spawn failed");
            }
            DebugLog("create-process-done pid=" + processInfo.dwProcessId);

            if (!AssignProcessToJobObject(job, processInfo.hProcess))
            {
                TerminateProcess(processInfo.hProcess, 126);
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "AssignProcessToJobObject failed");
            }
            DebugLog("job-assigned pid=" + processInfo.dwProcessId);
            if (ResumeThread(processInfo.hThread) == uint.MaxValue)
            {
                TerminateProcess(processInfo.hProcess, 126);
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "ResumeThread failed");
            }
            DebugLog("thread-resumed pid=" + processInfo.dwProcessId);

            WaitForSingleObject(processInfo.hProcess, INFINITE);
            DebugLog("wait-finished pid=" + processInfo.dwProcessId);
            uint exitCode;
            if (!GetExitCodeProcess(processInfo.hProcess, out exitCode))
            {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "GetExitCodeProcess failed");
            }
            return unchecked((int)exitCode);
        }
        finally
        {
            if (processInfo.hThread != IntPtr.Zero) CloseHandle(processInfo.hThread);
            if (processInfo.hProcess != IntPtr.Zero) CloseHandle(processInfo.hProcess);
            CloseHandle(job);
        }
    }

    private static string BuildCommandLine(string[] args)
    {
        StringBuilder builder = new StringBuilder();
        for (int i = 0; i < args.Length; i++)
        {
            if (i > 0) builder.Append(' ');
            builder.Append(QuoteWindowsArgument(args[i]));
        }
        return builder.ToString();
    }

    private static string QuoteWindowsArgument(string value)
    {
        if (value.Length == 0) return "\"\"";
        bool needsQuotes = false;
        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\v' || c == '"')
            {
                needsQuotes = true;
                break;
            }
        }
        if (!needsQuotes) return value;

        StringBuilder result = new StringBuilder();
        result.Append('"');
        int backslashes = 0;
        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            if (c == '\\')
            {
                backslashes++;
                continue;
            }
            if (c == '"')
            {
                result.Append('\\', backslashes * 2 + 1);
                result.Append('"');
                backslashes = 0;
                continue;
            }
            if (backslashes > 0)
            {
                result.Append('\\', backslashes);
                backslashes = 0;
            }
            result.Append(c);
        }
        if (backslashes > 0)
        {
            result.Append('\\', backslashes * 2);
        }
        result.Append('"');
        return result.ToString();
    }
}
