#!/usr/bin/env python3
"""Record GPU training jobs in GPU Observatory.

Standard library only. Typical use by an agent:

    gpujob.py run --name llama-ft --project nlp --gpus 0,1 --detach --log runs/ft.log -- python train.py --lr 3e-4
    gpujob.py queue --name sweep-b --project nlp --gpus 0 --script train.py --planned 2026-11-15T09:00
    gpujob.py run --job job_xxx --detach --log runs/b.log -- python train.py ...
    gpujob.py list --state running

Configuration: GPU_OBSERVATORY_URL / GPU_OBSERVATORY_TOKEN, or ~/.config/gpu-observatory/jobs.json
written by `gpujob.py login`. The hub being unreachable never stops or fails a training run.
"""
import argparse
import json
import os
import re
import shlex
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

VERSION = '1.0'
CONFIG = Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config')) / 'gpu-observatory' / 'jobs.json'
SPOOL = Path(os.environ.get('XDG_STATE_HOME', Path.home() / '.local' / 'state')) / 'gpu-observatory' / 'pending'
HEARTBEAT_SECONDS = 30
SECRET = re.compile(r'(key|token|secret|passw|pwd|auth|credential)', re.I)


def die(message, code=2):
    print('gpujob: ' + message, file=sys.stderr)
    sys.exit(code)


def config():
    url, token = os.environ.get('GPU_OBSERVATORY_URL'), os.environ.get('GPU_OBSERVATORY_TOKEN')
    if not (url and token) and CONFIG.exists():
        data = json.loads(CONFIG.read_text())
        url, token = url or data.get('url'), token or data.get('token')
    if not url or not token:
        die('not configured: run `gpujob.py login --url https://HUB` or set GPU_OBSERVATORY_URL and GPU_OBSERVATORY_TOKEN')
    if not url.startswith('https://') and not re.match(r'^http://(127\.0\.0\.1|localhost)(:\d+)?$', url.rstrip('/')):
        die('hub URL must use HTTPS')
    return url.rstrip('/'), token


def call(method, path, body=None, retries=0):
    url, token = config()
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url + path, data=data, method=method, headers={
            'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'User-Agent': 'gpujob/' + VERSION})
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return json.loads(resp.read() or b'{}')
        except urllib.error.HTTPError as e:
            try:
                message = json.loads(e.read()).get('error') or str(e)
            except Exception:
                message = str(e)
            if e.code in (429, 502, 503, 504) and attempt < retries:
                time.sleep(min(30, 2 ** attempt))
                continue
            raise RuntimeError('%s %s -> %s %s' % (method, path, e.code, message))
        except (urllib.error.URLError, OSError) as e:
            if attempt < retries:
                time.sleep(min(30, 2 ** attempt))
                continue
            raise ConnectionError(str(e))


def spool(method, path, body):
    SPOOL.mkdir(parents=True, exist_ok=True, mode=0o700)
    name = SPOOL / ('%d-%d.json' % (time.time() * 1000, os.getpid()))
    name.write_text(json.dumps({'method': method, 'path': path, 'body': body}))
    os.chmod(name, 0o600)


def flush():
    """Deliver results that could not be sent earlier (e.g. hub offline when a run ended)."""
    if not SPOOL.exists():
        return
    for item in sorted(SPOOL.glob('*.json')):
        try:
            entry = json.loads(item.read_text())
            call(entry['method'], entry['path'], entry['body'])
            item.unlink()
        except ConnectionError:
            return
        except RuntimeError as e:
            print('gpujob: dropping undeliverable record %s (%s)' % (item.name, e), file=sys.stderr)
            item.unlink()


def redact(argv):
    out, hide = [], False
    for arg in argv:
        if hide:
            out.append('***'); hide = False; continue
        m = re.match(r'^(-{0,2}[\w.-]+)=(.*)$', arg)
        if m and SECRET.search(m.group(1)):
            out.append(m.group(1) + '=***'); continue
        if arg.startswith('-') and SECRET.search(arg):
            hide = True
        out.append(arg)
    return shlex.join(out) if hasattr(shlex, 'join') else ' '.join(shlex.quote(a) for a in out)


def guess_script(argv):
    for i, arg in enumerate(argv):
        if arg == '-m' and i + 1 < len(argv):
            return '-m ' + argv[i + 1]
        if re.search(r'\.(py|sh|bash|ipynb|lua|jl|R)$', arg) and not arg.startswith('-'):
            return arg
    return argv[0] if argv else None


def git_ref(cwd):
    try:
        commit = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=cwd, capture_output=True, text=True, timeout=5).stdout.strip()
        branch = subprocess.run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd=cwd, capture_output=True, text=True, timeout=5).stdout.strip()
        dirty = subprocess.run(['git', 'status', '--porcelain', '-uno'], cwd=cwd, capture_output=True, text=True, timeout=5).stdout.strip()
        return (branch + '@' if branch and branch != 'HEAD' else '') + commit + ('-dirty' if dirty else '') if commit else None
    except Exception:
        return None


def parse_gpus(value):
    if value is None or value == '':
        return None
    try:
        return sorted({int(x) for x in str(value).split(',') if x.strip() != ''})
    except ValueError:
        return None  # e.g. CUDA_VISIBLE_DEVICES with UUIDs; inferred from nvidia-smi instead


def parse_time(value):
    if not value:
        return None
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.astimezone()
    return int(dt.timestamp() * 1000)


def extras(pairs):
    out = {}
    for pair in pairs or []:
        if '=' not in pair:
            die('--extra expects KEY=VALUE')
        k, v = pair.split('=', 1)
        out[k] = v
    return out or None


def process_tree(root):
    try:
        rows = subprocess.run(['ps', '-A', '-o', 'pid=,ppid=,rss='], capture_output=True, text=True, timeout=10).stdout.split('\n')
    except Exception:
        return [root], None
    children, rss = {}, {}
    for row in rows:
        parts = row.split()
        if len(parts) == 3 and parts[0].isdigit():
            pid, ppid = int(parts[0]), int(parts[1])
            children.setdefault(ppid, []).append(pid)
            rss[pid] = int(parts[2]) if parts[2].isdigit() else 0
    tree, stack = [], [root]
    while stack:
        pid = stack.pop()
        if pid in rss or pid == root:
            tree.append(pid)
            stack.extend(children.get(pid, []))
    total = sum(rss.get(p, 0) for p in tree)
    return tree, round(total / 1024, 1) if total else None


def gpu_usage(pids):
    """VRAM and GPU indices used by the given PIDs, via nvidia-smi (None when unavailable)."""
    try:
        index = {}
        for row in subprocess.run(['nvidia-smi', '--query-gpu=index,uuid', '--format=csv,noheader'], capture_output=True, text=True, timeout=10).stdout.splitlines():
            i, uuid = [x.strip() for x in row.split(',')]
            index[uuid] = int(i)
        used, gpus = 0.0, set()
        for row in subprocess.run(['nvidia-smi', '--query-compute-apps=pid,gpu_uuid,used_memory', '--format=csv,noheader,nounits'],
                                  capture_output=True, text=True, timeout=10).stdout.splitlines():
            parts = [x.strip() for x in row.split(',')]
            if len(parts) == 3 and parts[0].isdigit() and int(parts[0]) in pids:
                gpus.add(index.get(parts[1]))
                try:
                    used += float(parts[2])
                except ValueError:
                    pass
        gpus.discard(None)
        return (used if gpus else None), sorted(gpus)
    except Exception:
        return None, []


def read_status(path):
    try:
        data = json.loads(Path(path).read_text())
        out = {}
        if isinstance(data.get('progress'), (int, float)):
            out['progress'] = max(0.0, min(1.0, float(data['progress'])))
        if isinstance(data.get('message'), str):
            out['message'] = data['message'][:300]
        if isinstance(data.get('extra'), dict):
            out['extra'] = data['extra']
        return out
    except Exception:
        return {}


def describe(args, command=None):
    body = {k: v for k, v in {
        'name': args.name, 'project': args.project, 'notes': args.notes, 'agent': args.agent or os.environ.get('GPUJOB_AGENT'),
        'tags': args.tag or None, 'extra': extras(args.extra), 'host': args.host or socket.gethostname(),
        'gpus': parse_gpus(args.gpus), 'logPath': getattr(args, 'log', None) and str(Path(args.log).resolve()),
    }.items() if v is not None}
    if getattr(args, 'script', None):
        body['script'] = args.script
    if command:
        body.setdefault('script', guess_script(command))
        body['command'] = redact(command)
        body['workdir'] = os.getcwd()
        ref = git_ref(os.getcwd())
        if ref:
            body['gitRef'] = ref
    return body


def cmd_login(args):
    token = args.token or (sys.stdin.readline().strip() if not sys.stdin.isatty() else __import__('getpass').getpass('Job API token (gjt_…): '))
    if not token.startswith('gjt_'):
        die('expected a training-job token starting with gjt_ (create one under My devices → Training job API tokens)')
    CONFIG.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    CONFIG.write_text(json.dumps({'url': args.url.rstrip('/'), 'token': token}))
    os.chmod(CONFIG, 0o600)
    os.environ['GPU_OBSERVATORY_URL'], os.environ['GPU_OBSERVATORY_TOKEN'] = args.url.rstrip('/'), token
    result = call('GET', '/api/jobs?limit=1')
    print('ok: connected (%d running, %d queued)' % (result['summary']['running'], result['summary']['queued']))


def cmd_queue(args):
    if not args.name:
        die('--name is required')
    body = describe(args)
    body['status'] = 'queued'
    body['plannedAt'] = parse_time(args.planned)
    if args.client_key:
        body['clientKey'] = args.client_key
    job = call('POST', '/api/jobs', {k: v for k, v in body.items() if v is not None}, retries=3)['job']
    print(json.dumps(job, ensure_ascii=False) if args.json else job['id'])


def detach(args, argv):
    if not args.log:
        die('--detach needs --log PATH for the run output')
    log = Path(args.log).resolve()
    log.parent.mkdir(parents=True, exist_ok=True)
    marker = log.with_name(log.name + '.gpujob-id')
    if marker.exists():
        marker.unlink()
    sep = argv.index('--') if '--' in argv else len(argv)
    child = [sys.executable, os.path.abspath(__file__), 'run'] + [a for a in argv[:sep] if a != '--detach'] + argv[sep:]
    with open(log, 'ab') as out:
        subprocess.Popen(child, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, start_new_session=True,
                         env={**os.environ, 'GPUJOB_ID_FILE': str(marker)})
    for _ in range(150):
        if marker.exists() and marker.read_text().strip():
            print(marker.read_text().strip())
            marker.unlink()
            return
        time.sleep(0.1)
    print('gpujob: started in background; job id not confirmed yet, see %s' % log, file=sys.stderr)


def cmd_run(args, argv):
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        die('nothing to run: put the training command after --')
    if not args.job and not args.name:
        die('--name is required (or --job ID to start a queued job)')
    if args.detach:
        return detach(args, argv)
    try:
        flush()
    except Exception:
        pass
    body = describe(args, command)
    gpus = body.get('gpus')
    env = dict(os.environ)
    if gpus is None:
        gpus = parse_gpus(env.get('CUDA_VISIBLE_DEVICES'))
    elif 'CUDA_VISIBLE_DEVICES' not in env:
        env['CUDA_VISIBLE_DEVICES'] = ','.join(map(str, gpus))
    status_file = Path(args.log).resolve().with_suffix('.status.json') if args.log else Path('/tmp/gpujob-%d.status.json' % os.getpid())
    env['GPUJOB_STATUS_FILE'] = str(status_file)

    child = subprocess.Popen(command, env=env, start_new_session=True)
    stopping = {'signal': None}

    def forward(signum, _frame):
        stopping['signal'] = signum
        try:
            os.killpg(child.pid, signum)
        except ProcessLookupError:
            pass
    for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(s, forward)

    job_id = None
    start = {**body, 'pid': child.pid, 'pids': [child.pid], 'startedAt': int(time.time() * 1000)}
    if gpus is not None:
        start['gpus'] = gpus
    try:
        if args.job:
            job_id = call('POST', '/api/jobs/%s/start' % args.job, {k: v for k, v in start.items() if k not in ('name',)}, retries=3)['job']['id']
        else:
            start['status'] = 'running'
            job_id = call('POST', '/api/jobs', start, retries=3)['job']['id']
        env['GPUJOB_ID'] = job_id
        print('gpujob: recording %s' % job_id, file=sys.stderr)
    except Exception as e:
        print('gpujob: could not register job (%s); training continues unrecorded' % e, file=sys.stderr)
    if os.environ.get('GPUJOB_ID_FILE'):
        Path(os.environ['GPUJOB_ID_FILE']).write_text(job_id or 'unregistered')

    peak = {'ram': 0.0, 'vram': 0.0}
    done = threading.Event()

    def sample():
        tree, ram = process_tree(child.pid)
        vram, seen = gpu_usage(set(tree))
        if ram:
            peak['ram'] = max(peak['ram'], ram)
        if vram:
            peak['vram'] = max(peak['vram'], vram)
        beat = {'ramMiB': ram, 'vramMiB': vram, 'pids': tree[:512]}
        if gpus is None and seen:
            beat['gpus'] = seen
        beat.update(read_status(status_file))
        return {k: v for k, v in beat.items() if v is not None}

    def heartbeat():
        while not done.wait(HEARTBEAT_SECONDS if job_id else 3600):
            if job_id:
                try:
                    call('POST', '/api/jobs/%s/heartbeat' % job_id, sample())
                except Exception as e:
                    print('gpujob: heartbeat failed (%s)' % e, file=sys.stderr)
    if job_id:
        try:
            time.sleep(min(5, HEARTBEAT_SECONDS))
            if child.poll() is None:
                call('POST', '/api/jobs/%s/heartbeat' % job_id, sample())
        except Exception:
            pass
    threading.Thread(target=heartbeat, daemon=True).start()
    code = child.wait()
    done.set()
    if job_id:
        status = 'succeeded' if code == 0 else 'cancelled' if stopping['signal'] in (signal.SIGINT, signal.SIGTERM) else 'failed'
        result = {'status': status, 'exitCode': code, 'endedAt': int(time.time() * 1000), 'peakRamMiB': peak['ram'] or None, 'peakVramMiB': peak['vram'] or None}
        result.update({k: v for k, v in read_status(status_file).items() if k == 'message'})
        if code < 0:
            result['message'] = result.get('message') or 'terminated by signal %d' % -code
        result = {k: v for k, v in result.items() if v is not None}
        try:
            call('POST', '/api/jobs/%s/finish' % job_id, result, retries=6)
        except ConnectionError:
            spool('POST', '/api/jobs/%s/finish' % job_id, result)
            print('gpujob: hub unreachable; result saved and will be sent by the next gpujob command', file=sys.stderr)
        except RuntimeError as e:
            print('gpujob: could not record result (%s)' % e, file=sys.stderr)
        print('gpujob: %s %s (exit %d)' % (job_id, status, code), file=sys.stderr)
    try:
        status_file.unlink()
    except OSError:
        pass
    sys.exit(code if code >= 0 else 128 - code)


def fmt_job(j):
    hours = '%.2f GPU·h' % j['gpuHours'] if j.get('gpuHours') is not None else '—'
    where = '%s:%s' % (j.get('hostName') or j.get('hostname') or '?', ','.join(map(str, j.get('gpus') or [])) or '-')
    state = 'lost' if j.get('lost') else j['status']
    return '%-22s %-10s %-24s %-14s %-18s %s' % (j['id'], state, (j['name'] or '')[:24], (j.get('project') or '-')[:14], where[:18], hours)


def cmd_list(args):
    flush()
    query = '/api/jobs?state=%s&limit=%d' % (args.state, args.limit)
    if args.project:
        query += '&project=' + urllib.request.quote(args.project)
    result = call('GET', query)
    if args.json:
        print(json.dumps(result['jobs'], ensure_ascii=False, indent=2))
        return
    for j in result['jobs']:
        print(fmt_job(j))
    s = result['summary']
    print('-- %d running, %d queued, %.1f GPU·h this month' % (s['running'], s['queued'], s['gpuHours']), file=sys.stderr)


def cmd_show(args):
    print(json.dumps(call('GET', '/api/jobs/' + args.id)['job'], ensure_ascii=False, indent=2))


def cmd_status(args):
    body = {k: v for k, v in {'message': args.message, 'progress': args.progress, 'extra': extras(args.extra)}.items() if v is not None}
    call('POST', '/api/jobs/%s/heartbeat' % args.id, body, retries=2)
    print('ok')


def cmd_finish(args):
    body = {k: v for k, v in {'status': args.status, 'exitCode': args.exit_code, 'message': args.message}.items() if v is not None}
    print(call('POST', '/api/jobs/%s/finish' % args.id, body, retries=3)['job']['status'])


def cmd_cancel(args):
    print(call('POST', '/api/jobs/%s/cancel' % args.id, {'message': args.message} if args.message else {}, retries=3)['job']['status'])


def cmd_update(args):
    body = describe(args)
    body.pop('host', None)
    if args.planned:
        body['plannedAt'] = parse_time(args.planned)
    print(call('PATCH', '/api/jobs/' + args.id, body, retries=2)['job']['id'])


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    p = argparse.ArgumentParser(prog='gpujob.py', description='Record GPU training jobs in GPU Observatory.')
    sub = p.add_subparsers(dest='cmd', required=True)

    def meta(sp, script=True):
        sp.add_argument('--name'); sp.add_argument('--project'); sp.add_argument('--notes')
        sp.add_argument('--gpus', help='comma-separated GPU indices, e.g. 0,1')
        sp.add_argument('--host', help='device name or hostname (default: this machine)')
        sp.add_argument('--agent', help='who launched it, e.g. claude-code')
        sp.add_argument('--tag', action='append'); sp.add_argument('--extra', action='append', metavar='KEY=VALUE')
        if script:
            sp.add_argument('--script', help='launch script (default: guessed from the command)')

    sp = sub.add_parser('login', help='save hub URL and job token (token read from stdin or prompt)')
    sp.add_argument('--url', required=True); sp.add_argument('--token', help='prefer stdin to keep it out of shell history')
    sp = sub.add_parser('queue', help='register a planned job')
    meta(sp); sp.add_argument('--planned', help='planned start, ISO time (local timezone if none)')
    sp.add_argument('--client-key', help='idempotency key: re-running returns the same job'); sp.add_argument('--json', action='store_true')
    sp = sub.add_parser('run', help='run a command and record it')
    meta(sp); sp.add_argument('--job', help='start this queued job instead of creating one')
    sp.add_argument('--detach', action='store_true', help='run in background (needs --log); prints the job id')
    sp.add_argument('--log', help='file for stdout/stderr when detached')
    sp.add_argument('command', nargs=argparse.REMAINDER)
    sp = sub.add_parser('list'); sp.add_argument('--state', default='all', choices=['all', 'running', 'queued', 'finished'])
    sp.add_argument('--project'); sp.add_argument('--limit', type=int, default=30); sp.add_argument('--json', action='store_true')
    sp = sub.add_parser('show'); sp.add_argument('id')
    sp = sub.add_parser('status', help='report progress/message for a running job')
    sp.add_argument('id'); sp.add_argument('--message'); sp.add_argument('--progress', type=float); sp.add_argument('--extra', action='append')
    sp = sub.add_parser('finish', help='close a job not run through `run`')
    sp.add_argument('id'); sp.add_argument('--status', required=True, choices=['succeeded', 'failed', 'cancelled'])
    sp.add_argument('--exit-code', type=int); sp.add_argument('--message')
    sp = sub.add_parser('cancel'); sp.add_argument('id'); sp.add_argument('--message')
    sp = sub.add_parser('update', help='edit description fields'); sp.add_argument('id'); meta(sp); sp.add_argument('--planned')
    sub.add_parser('flush', help='send results saved while the hub was unreachable')

    args = p.parse_args(argv)
    try:
        if args.cmd == 'run':
            return cmd_run(args, argv[argv.index('run') + 1:])
        {'login': cmd_login, 'queue': cmd_queue, 'list': cmd_list, 'show': cmd_show, 'status': cmd_status,
         'finish': cmd_finish, 'cancel': cmd_cancel, 'update': cmd_update, 'flush': lambda a: (flush(), print('ok'))}[args.cmd](args)
    except (RuntimeError, ConnectionError) as e:
        die(str(e), 1)


if __name__ == '__main__':
    main()
