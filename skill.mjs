import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Public, secret-free files that let an agent install the gpu-jobs skill from one URL:
// "read https://HUB/skill and follow it". Tokens are never part of these files.
const root = dirname(fileURLToPath(import.meta.url));
const skill = readFileSync(join(root, 'skills/gpu-jobs/SKILL.md'), 'utf8');
const wrapper = readFileSync(join(root, 'skills/gpu-jobs/scripts/gpujob.py'));

export function skillFiles(origin) {
  const hub = String(origin).replace(/\/+$/, '');
  const pinned = skill.replaceAll('https://HUB', hub)
    .replace(/^- `HUB` is the dashboard origin.*$/m, `- The hub for this installation is ${hub}.`);
  const guide = `# Install the gpu-jobs skill for ${hub}

You are an AI agent and the user wants you to record GPU training jobs in GPU Observatory (${hub}). Do these steps now, then report what you did.

## 1. Install the skill files

Put them where you load skills. Claude Code: \`~/.claude/skills/gpu-jobs/\`. Other agents: your own skills directory; if you have none, save SKILL.md somewhere persistent and reference it from your global instructions file (e.g. AGENTS.md).

\`\`\`bash
D="$HOME/.claude/skills/gpu-jobs"   # adjust for your agent
mkdir -p "$D/scripts"
curl -fsSL ${hub}/skills/gpu-jobs/SKILL.md -o "$D/SKILL.md"
curl -fsSL ${hub}/gpujob.py -o "$D/scripts/gpujob.py" && chmod +x "$D/scripts/gpujob.py"
\`\`\`

Then read \`$D/SKILL.md\`; it is the rule for every training run from now on.

## 2. Install the wrapper on each GPU host

On every machine where you launch training (locally or over SSH; Python 3.8+, no packages needed):

\`\`\`bash
mkdir -p ~/.local/bin && curl -fsSL ${hub}/gpujob.py -o ~/.local/bin/gpujob && chmod +x ~/.local/bin/gpujob
~/.local/bin/gpujob list --limit 1
\`\`\`

## 3. Connect it to the hub

If the user already gave you a command containing \`gpujob login\`, run it on each GPU host. Otherwise, when \`gpujob list\` says "not configured", ask the user to open ${hub}/devices → **Training job API tokens** → **Create token** and send you the token (\`gjt_…\`), then run on each host:

\`\`\`bash
printf '%s\\n' 'gjt_…' | ~/.local/bin/gpujob login --url ${hub}
\`\`\`

Never print the token back, commit it, or store it anywhere except through \`gpujob login\` (it writes ~/.config/gpu-observatory/jobs.json, mode 600).

## 4. Verify

\`~/.local/bin/gpujob list --limit 1\` must exit 0 and end with a summary line like \`-- 0 running, 0 queued, 0.0 GPU·h this month\`. Tell the user the skill is installed and on which hosts the wrapper is configured.
`;
  return new Map([
    ['/skill', { body: guide, type: 'text/markdown; charset=utf-8' }],
    ['/skill.md', { body: guide, type: 'text/markdown; charset=utf-8' }],
    ['/skills/gpu-jobs/SKILL.md', { body: pinned, type: 'text/markdown; charset=utf-8' }],
    ['/gpujob.py', { body: wrapper, type: 'text/x-python; charset=utf-8' }],
  ]);
}
