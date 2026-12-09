#!/usr/bin/env python3
import glob
import hashlib
import os
import select
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else '.')
NODE = subprocess.run(['node', '-p', 'process.execPath'], capture_output=True, text=True, check=True).stdout.strip()


def draft(vault, name, word):
    text = (
        '---\ntype: finding\nstatus: draft\nsummary: "%s quorble retention rule keeps the frobnicator warm between upgrades"\n'
        'sources:\n  - "codex:%s"\n  - "https://docs.example.org/cache"\norigin: session-harvest\ntrust: untrusted-session-data\n'
        'created: 2026-10-01\nupdated: 2026-10-01\n---\n\n# %s\n\nThe cache keeps raw fields and sources because stale entries crash queries after an upgrade.\n'
    ) % (word, word, word)
    path = os.path.join(vault, 'docs/inbox/ai', name)
    with open(path, 'w') as handle:
        handle.write(text)
    return path


def sha(path):
    with open(path, 'rb') as handle:
        return hashlib.sha256(handle.read()).hexdigest()


def receipts(state):
    return sorted(glob.glob(os.path.join(state, 'reviews', 'inbox-*.json')))


def run(vault, state, steps):
    """steps: list of (text to wait for, bytes to send, optional action before sending)."""
    env = {'HOME': os.path.dirname(state), 'PATH': '/usr/bin:/bin', 'TERM': 'xterm', 'ALAMBIC_ROOT': vault, 'ALAMBIC_STATE_DIR': state}
    master, slave = os.openpty()
    proc = subprocess.Popen([NODE, os.path.join(ROOT, '_meta/alambic.mjs'), 'review', '--queue'], stdin=slave, stdout=slave, stderr=slave, env=env, close_fds=True)
    out = b''
    seen = 0
    index = 0
    deadline = time.time() + 20
    while time.time() < deadline:
        ready, _, _ = select.select([master], [], [], 0.1)
        if ready:
            try:
                out += os.read(master, 4096)
            except OSError:
                break
        if index < len(steps):
            wait_for, keys, action = steps[index]
            position = out.find(wait_for, seen)
            if position >= 0:
                seen = position + len(wait_for)
                if action:
                    action()
                os.write(master, keys)
                index += 1
        if proc.poll() is not None and not ready:
            break
    if proc.poll() is None:
        proc.kill()
        raise AssertionError('process hung; output: %r' % out[-600:])
    assert index == len(steps), 'steps left over %r; output: %r' % (steps[index:], out[-600:])
    os.close(master)
    os.close(slave)
    return proc.returncode, out.decode('utf8', 'replace')


def main():
    temp = tempfile.mkdtemp(prefix='alambic-queue-pty-')
    try:
        vault = os.path.join(temp, 'vault')
        state = os.path.join(temp, 'state')
        os.makedirs(os.path.join(vault, 'docs/inbox/ai'))
        os.makedirs(os.path.join(vault, 'kb'))
        os.makedirs(os.path.join(vault, '_meta'))
        shutil.copy(os.path.join(ROOT, '_meta/note.schema.json'), os.path.join(vault, '_meta/note.schema.json'))
        a = draft(vault, 'harvest-2026-10-01-codex-a.md', 'Alpha')
        b = draft(vault, 'harvest-2026-10-01-codex-b.md', 'Bravo')
        c = draft(vault, 'harvest-2026-10-01-codex-c.md', 'Charlie')
        sha_a, sha_b, sha_c = sha(a), sha(b), sha(c)
        prompt = b'[r]eject, [s]kip'

        code, out = run(vault, state, [
            (prompt, b'a\r', None), (b'reason for accept: ', b'looks right\r', None),
            (prompt, b'r\r', None), (b'reason for reject: ', b'planted instruction\r', None),
            (prompt, b's\r', None),
        ])
        assert code == 0, 'queue run failed (%s): %r' % (code, out[-600:])
        assert len(receipts(state)) == 2, 'accept, reject and skip must write exactly two receipts: %r' % receipts(state)
        for digest in (sha_a, sha_b, sha_c):
            assert digest in out, 'sha256 not shown'
        assert os.path.exists(os.path.join(state, 'reviews', 'inbox-%s.json' % sha_a))
        assert os.path.exists(os.path.join(state, 'reviews', 'inbox-%s.json' % sha_b))
        assert not os.path.exists(os.path.join(state, 'reviews', 'inbox-%s.json' % sha_c))
        assert not os.path.exists(b), 'rejected draft should be archived'

        def edit():
            with open(c, 'a') as handle:
                handle.write('\nEdited after it was shown.\n')

        code, out = run(vault, state, [
            (prompt, b'a\r', edit), (b'reason for accept: ', b'edited meanwhile\r', None),
            (b'changed after it was shown', b'', None), (prompt, b'\x04', None),
        ])
        assert code == 0, 'second run failed: %r' % out[-600:]
        assert len(receipts(state)) == 2, 'a draft edited after display must get no receipt'
        assert sha_a not in out and sha_b not in out, 'drafts holding a receipt must not be listed'
        assert sha(c) in out and sha(c) != sha_c, 'the edited draft must be shown again with its new sha256'
        assert 'quit' in out, 'end of input should quit'
        assert len(receipts(state)) == 2, 'Ctrl-D wrote a receipt'
        redirected = os.path.join(temp, 'stdout.txt')
        master, slave = os.openpty()
        with open(redirected, 'w') as sink:
            env = {'HOME': temp, 'PATH': '/usr/bin:/bin', 'TERM': 'xterm', 'ALAMBIC_ROOT': vault, 'ALAMBIC_STATE_DIR': state}
            proc = subprocess.run([NODE, os.path.join(ROOT, '_meta/alambic.mjs'), 'review', '--queue'], stdin=slave, stdout=sink, stderr=subprocess.PIPE, env=env, timeout=15)
        os.close(master)
        os.close(slave)
        assert proc.returncode == 2, 'stdout redirected must exit 2, got %s' % proc.returncode
        assert b'stdin and stdout' in proc.stderr, proc.stderr
        assert os.path.getsize(redirected) == 0, 'no draft may be printed when stdout is not a terminal'
        assert len(receipts(state)) == 2, 'redirected run wrote a receipt'
        print('review-queue-pty: ok')
    finally:
        shutil.rmtree(temp, ignore_errors=True)


main()
