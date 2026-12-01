import errno
import fcntl
import os
import pty
import pwd
import select
import signal
import struct
import sys
import termios


def resize(fd, cols, rows, width, height):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, width, height))


def read_input(size):
    data = bytearray()
    while len(data) < size:
        chunk = os.read(0, size - len(data))
        if not chunk:
            raise EOFError
        data.extend(chunk)
    return data


def write_output(data):
    view = memoryview(data)
    while view:
        view = view[os.write(1, view):]


def forward_output(master):
    try:
        data = os.read(master, 32768)
    except BlockingIOError:
        return None
    except OSError as error:
        if error.errno != errno.EIO:
            raise
        return False
    if not data:
        return False
    write_output(data)
    return True


def relay(pid, master):
    os.set_blocking(master, False)
    pending = memoryview(b'')
    open_master = True
    while True:
        readers = [master] if open_master else []
        if not pending:
            readers.append(0)
        readable, writable, _ = select.select(readers, [master] if pending else [], [], 0.25)
        if master in readable and forward_output(master) is False:
            open_master = False
            pending = memoryview(b'')
        if pending and master in writable:
            try:
                pending = pending[os.write(master, pending):]
            except BlockingIOError:
                pass
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                open_master = False
                pending = memoryview(b'')
        if 0 in readable:
            # A zero payload length is followed by four uint16 dimensions.
            length, = struct.unpack('!I', read_input(4))
            if length:
                data = read_input(length)
                if open_master:
                    pending = memoryview(data)
            else:
                dimensions = struct.unpack('!4H', read_input(8))
                if open_master:
                    resize(master, *dimensions)
        exited, status = os.waitpid(pid, os.WNOHANG)
        if exited:
            return status


def main():
    cols, rows, width, height = map(int, sys.argv[1:5])
    session_id, *argv = sys.argv[5:]
    if not argv:
        shell = pwd.getpwuid(os.getuid()).pw_shell or '/bin/sh'
        argv = [shell, '-l', '-i']
    os.environ['TERM'] = 'xterm-256color'
    os.environ['COLORTERM'] = 'truecolor'
    if session_id:
        os.environ['DSH_SESSION_ID'] = session_id

    ready_read, ready_write = os.pipe()
    pid, master = pty.fork()
    if pid == 0:
        os.close(ready_read)
        try:
            resize(1, cols, rows, width, height)
            os.write(ready_write, b'\0')
            os.close(ready_write)
            signal.signal(signal.SIGPIPE, signal.SIG_DFL)
            os.execv(argv[0], argv)
        except OSError as error:
            os.write(2, f'{error}\n'.encode())
            os._exit(127)

    os.close(ready_write)
    status = None
    try:
        ready = os.read(ready_read, 1)
        os.close(ready_read)
        if not ready:
            return 1
        write_output(ready)
        status = relay(pid, master)
        # Drain the PTY buffer without waiting for jobs still holding the slave.
        for _ in range(32):
            if not forward_output(master):
                break
        return os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)
    except (EOFError, BrokenPipeError):
        return 0
    finally:
        if status is None:
            try:
                foreground = os.tcgetpgrp(master)
            except OSError:
                foreground = pid
            for group in {pid, foreground}:
                if group <= 0:
                    continue
                try:
                    os.killpg(group, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        os.close(master)
        if status is None:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


sys.exit(main())
