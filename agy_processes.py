"""Read just the PIDs and creation times of live Windows Antigravity CLIs."""
import os
import threading
import time

POLL_S = 15
_poll_lock = threading.Lock()
_next_poll = 0.0
_cached = ()


def agy_processes():
    """(pid, started_at) pairs; use a monotonic clock so wall-clock changes don't affect polling."""
    if os.name != "nt":
        return ()
    global _next_poll, _cached
    with _poll_lock:
        if time.monotonic() >= _next_poll:
            try:
                _cached = tuple(_windows_agy_processes())
            except OSError:
                _cached = ()
            _next_poll = time.monotonic() + POLL_S
        return _cached


def _windows_agy_processes():
    import ctypes as ct
    from ctypes import wintypes as wt

    class ProcessEntry(ct.Structure):  # PROCESSENTRY32W; th32DefaultHeapID is pointer-sized
        _fields_ = [("size", wt.DWORD), ("usage", wt.DWORD), ("pid", wt.DWORD),
                    ("heap", ct.c_size_t), ("module", wt.DWORD), ("threads", wt.DWORD),
                    ("parent", wt.DWORD), ("priority", wt.LONG), ("flags", wt.DWORD),
                    ("exe", wt.WCHAR * 260)]

    kernel = ct.WinDLL("kernel32", use_last_error=True)

    def api(name, result, *args):
        fn = getattr(kernel, name)
        fn.restype, fn.argtypes = result, args
        return fn

    snapshot = api("CreateToolhelp32Snapshot", wt.HANDLE, wt.DWORD, wt.DWORD)
    first = api("Process32FirstW", wt.BOOL, wt.HANDLE, ct.POINTER(ProcessEntry))
    next_entry = api("Process32NextW", wt.BOOL, wt.HANDLE, ct.POINTER(ProcessEntry))
    open_process = api("OpenProcess", wt.HANDLE, wt.DWORD, wt.BOOL, wt.DWORD)
    times = api("GetProcessTimes", wt.BOOL, wt.HANDLE, *([ct.POINTER(wt.FILETIME)] * 4))
    close = api("CloseHandle", wt.BOOL, wt.HANDLE)

    before_snapshot = time.time()
    handle = snapshot(0x00000002, 0)  # TH32CS_SNAPPROCESS
    if handle == ct.c_void_p(-1).value:
        return
    try:
        entry = ProcessEntry(size=ct.sizeof(ProcessEntry))
        found = first(handle, ct.byref(entry))
        while found:
            if entry.exe.casefold() == "agy.exe":
                process = open_process(0x1000, False, entry.pid)  # PROCESS_QUERY_LIMITED_INFORMATION
                if process:
                    try:
                        created, exited, kernel_time, user_time = (wt.FILETIME() for _ in range(4))
                        if times(process, ct.byref(created), ct.byref(exited),
                                 ct.byref(kernel_time), ct.byref(user_time)):
                            ticks = (created.dwHighDateTime << 32) | created.dwLowDateTime
                            started = (ticks - 116444736000000000) / 10_000_000  # FILETIME -> Unix seconds
                            # Don't mistake a PID reused after the snapshot for the process it listed.
                            if 0 < started <= before_snapshot:
                                yield entry.pid, started
                    finally:
                        close(process)
            found = next_entry(handle, ct.byref(entry))
    finally:
        close(handle)
