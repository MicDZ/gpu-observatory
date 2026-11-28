// Invented training jobs for the local demo. In-memory only.
import { JobStore } from '../jobs.mjs';
const M = 60000, H = 60 * M;

export function demoJobs() {
  let offset = 0;
  const store = new JobStore({ now: () => Date.now() - offset });
  const at = (ms, fn) => { offset = ms; try { return fn(); } finally { offset = 0; } };
  const owner = 'legacy-admin', lostIds = new Set();
  const running = [
    { name: 'llama3-8b-lora-r16', project: 'chat-ft', host: 'atlas-01', gpus: [0, 1], ago: 5.2 * H, ram: 41200, vram: 2 * 61200, progress: 0.62, message: 'epoch 3/5 · loss 0.814 · eval 71.2', script: 'train.py', command: 'torchrun --nproc_per_node 2 train.py --config cfg/lora-r16.yaml', notes: 'LoRA r=16 on sft-50k; compare with r=8 baseline.', extra: { lr: '2e-4', dataset: 'sft-50k' } },
    { name: 'vit-b16-distill', project: 'vision', host: 'atlas-01', gpus: [2], ago: 1.4 * H, ram: 18600, vram: 34800, progress: 0.18, message: 'step 9k/50k', script: 'distill.py', command: 'python distill.py --teacher vit-l --student vit-b16' },
    { name: 'whisper-small-zh', project: 'speech', host: 'orion-02', gpus: [0, 1], ago: 11.5 * H, ram: 26300, vram: 2 * 50100, progress: 0.91, message: 'epoch 9/10 · WER 7.8', script: 'finetune_asr.py', command: 'accelerate launch finetune_asr.py --lang zh' },
    { name: 'reward-model-v2', project: 'chat-ft', host: 'orion-02', gpus: [2], ago: 3 * H, ram: 12100, vram: 35900, lost: true, script: 'rm_train.py', command: 'python rm_train.py --pairs prefs-v2' },
    { name: 'sd-xl-dreambooth', project: 'diffusion', host: 'nova-03', gpus: [0], ago: 47 * M, ram: 9800, vram: 19100, script: 'dreambooth.py', command: 'python dreambooth.py --instance cats' },
  ];
  for (const j of running) {
    const job = at(j.ago * 1, () => store.create(owner, { name: j.name, project: j.project, script: j.script, command: j.command, notes: j.notes, extra: j.extra, agent: 'claude-code', workdir: `/home/demo/${j.project}`, gitRef: 'main@3f9c2a1', status: 'running', gpus: j.gpus, pid: 40000 + j.gpus[0] }, { hostId: j.host, hostname: j.host }));
    at(j.lost ? 12 * M : 0, () => store.heartbeat(owner, job.id, { ramMiB: j.ram, vramMiB: j.vram, progress: j.progress, message: j.message }));
    if (j.lost) lostIds.add(job.id);
  }
  const queued = [
    { name: 'llama3-8b-lora-r32', project: 'chat-ft', gpus: [0, 1], planned: -3 * H, notes: 'after r16 finishes' },
    { name: 'vit-b16-distill-aug', project: 'vision', gpus: [2], planned: -6 * H, notes: 'stronger augmentation' },
    { name: 'eval-mmlu-sweep', project: 'chat-ft', gpus: [3] },
  ];
  for (const [i, q] of queued.entries()) at((20 - i) * M, () => store.create(owner, { name: q.name, project: q.project, gpus: q.gpus, notes: q.notes, script: q.project === 'vision' ? 'distill.py' : 'train.py', agent: 'claude-code', plannedAt: q.planned ? Date.now() - q.planned : null }));
  const finished = [
    ['llama3-8b-lora-r8', 'chat-ft', 2, 7.5, 'succeeded', 0, 'eval 69.4'], ['whisper-small-zh-lr', 'speech', 2, 2.1, 'failed', 1, 'CUDA out of memory'],
    ['vit-b16-baseline', 'vision', 1, 9.8, 'succeeded', 0, 'top-1 81.3'], ['sd-xl-lora-dogs', 'diffusion', 1, 1.2, 'succeeded', 0, null],
    ['reward-model-v1', 'chat-ft', 1, 4.4, 'succeeded', 0, 'acc 0.71'], ['vit-b16-distill-test', 'vision', 1, 0.2, 'cancelled', -15, 'superseded'],
    ['tokenizer-bench', 'chat-ft', 1, 0.6, 'succeeded', 0, null], ['asr-data-filter', 'speech', 4, 3.3, 'succeeded', 0, null],
  ];
  let end = 7 * H;
  for (const [name, project, n, hours, status, code, message] of finished) {
    end += 5 * H;
    const job = at(end + hours * H, () => store.create(owner, { name, project, script: 'train.py', agent: 'claude-code', status: 'running', gpus: Array.from({ length: n }, (_, i) => i) }, { hostId: 'atlas-01', hostname: 'atlas-01' }));
    at(end + hours * H / 2, () => store.heartbeat(owner, job.id, { ramMiB: 6000 + n * 4000, vramMiB: n * 30000 }));
    at(end, () => store.finish(owner, job.id, { status, exitCode: code, message }));
  }
  // Keep the demo's running jobs alive except the one meant to look lost.
  store.touch = () => { for (const j of store.list(owner, { state: 'running', limit: 200 }).jobs) if (!lostIds.has(j.id) && Date.now() - j.heartbeatAt > 60000) store.heartbeat(owner, j.id, {}); };
  return store;
}
