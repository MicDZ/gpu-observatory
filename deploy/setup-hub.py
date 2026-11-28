#!/usr/bin/env python3
"""Compatibility wrapper: run the hub under an isolated, user-owned PM2 via the Node CLI.

Equivalent to: gpu-observatory start|setup [--state DIR] [--quick-tunnel | --tunnel-config FILE]
"""
import argparse
import os
from pathlib import Path
import shutil

parser = argparse.ArgumentParser()
parser.add_argument('--state', default=str(Path.home() / '.local/share/gpu-observatory-hub'))
tunnel = parser.add_mutually_exclusive_group()
tunnel.add_argument('--quick-tunnel', action='store_true')
tunnel.add_argument('--tunnel-config', help='Absolute path to a dedicated named-tunnel YAML config')
args = parser.parse_args()
node = shutil.which('node')
if not node:
    raise SystemExit('Node.js 22.16+ and npm must be on PATH')
cli = Path(__file__).resolve().parents[1] / 'bin/cli.mjs'
command = [node, str(cli), 'setup', '--state', str(Path(args.state).expanduser().resolve())]
if args.quick_tunnel:
    command.append('--quick-tunnel')
elif args.tunnel_config:
    command += ['--tunnel-config', str(Path(args.tunnel_config).expanduser().resolve())]
else:
    command.append('--no-tunnel')
if not (Path(args.state).expanduser() / 'config.json').exists():
    raise SystemExit('Run scripts/manage.mjs init first (or use: gpu-observatory setup)')
os.execv(node, command)
