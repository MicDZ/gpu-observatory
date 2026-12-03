// In-browser virtual backend for the static GitHub Pages demo.
// Loaded before the dashboard scripts; intercepts /api/* fetch calls and serves
// live-ticking synthetic telemetry entirely client-side (zero real infrastructure).
(() => {
  const GiB = 1024 ** 3;
  const TiB = 1024 ** 4;
  const startEpoch = Date.now();
  const queueEpoch = Math.floor(startEpoch / 60000) * 60000;
  const users = ['alice', 'bob', 'charlie', 'erin'];

  const hostSpecs = [
    ['atlas-01', 'NVIDIA H100 80GB HBM3', 4, 81920, 64, 512, 72, 62, 68],
    ['orion-02', 'NVIDIA A100-SXM4-80GB', 4, 81920, 48, 256, 48, 44, 42],
    ['nova-03', 'NVIDIA RTX 4090', 2, 24576, 32, 128, 29, 35, 81],
    ['vega-04', 'NVIDIA L40S', 2, 49152, 32, 192, 54, 49, 55],
  ];

  let devices = hostSpecs.map(([id]) => ({ id, name: id }));
  let customList = [
    { id: 'custom-demo-portal', name: 'Campus HPC portal' },
    { id: 'custom-demo-colab', name: 'Cloud Notebooks (Colab)' },
    { id: 'custom-demo-backup', name: 'Nightly backup' },
  ];
  let slurmList = [
    { id: 'demo-cluster', name: 'Aurora Research · Demo cluster', collectorUser: 'demo', scope: 'visible', intervalSeconds: 60 },
    { id: 'demo-cluster-b', name: 'Borealis · Demo cluster B', collectorUser: 'demo', scope: 'mine', intervalSeconds: 60 },
  ];
  let quotaList = [
    { id: 'quota-ag-1', name: 'Antigravity · Main' },
    { id: 'quota-ag-2', name: 'Antigravity · Alt' },
    { id: 'quota-codex', name: 'Codex · Pro' },
    { id: 'quota-claude', name: 'Claude · Max' },
  ];
  let jobTokens = [
    { id: 'tok-1', name: 'lab-agent', prefix: 'gjt_demo01', scope: 'write', createdAt: startEpoch - 86400000 * 5, lastUsedAt: startEpoch - 60000 },
    { id: 'tok-2', name: 'Mac · DemoBook', prefix: 'gvt_demo02', scope: 'read', createdAt: startEpoch - 86400000 * 2, lastUsedAt: startEpoch - 12000 },
  ];
  let userList = [
    { id: 'demo-admin', username: 'demo', role: 'admin', disabled: false, createdAt: startEpoch - 86400000 * 30 },
    { id: 'demo-alice', username: 'alice', role: 'user', disabled: false, createdAt: startEpoch - 86400000 * 14 },
  ];

  let jobs = [
    {
      id: 'job-101', name: 'llama3-8b-sft', project: 'llm-posttrain', status: 'running', lost: false,
      hostId: 'atlas-01', hostName: 'atlas-01', hostname: 'atlas-01', gpus: [0, 1],
      script: 'scripts/train_sft.py', command: 'torchrun --nproc_per_node=2 scripts/train_sft.py --lr 2e-5',
      workdir: '/workspace/llm-posttrain', gitRef: 'main@a84c91f', logPath: 'logs/sft-101.log',
      createdAt: startEpoch - 3 * 3600000, startedAt: startEpoch - 2.6 * 3600000, endedAt: null,
      durationMs: null, gpuHours: 5.2, ramMiB: 48200, peakRamMiB: 52400, vramMiB: 128400, peakVramMiB: 131200,
      avgUtilization: 92, progress: 0.68, message: 'epoch 2/3 · loss 0.842', tags: ['sft', 'bf16'], agent: 'demo-agent', exitCode: null, pid: 12000,
    },
    {
      id: 'job-102', name: 'vit-l-pretrain', project: 'vision-2026', status: 'running', lost: false,
      hostId: 'orion-02', hostName: 'orion-02', hostname: 'orion-02', gpus: [0, 1],
      script: 'train_vit.py', command: 'python train_vit.py --batch-size 256',
      workdir: '/workspace/vision', gitRef: 'feat/mae@31bd02a', logPath: 'logs/vit-102.log',
      createdAt: startEpoch - 5.2 * 3600000, startedAt: startEpoch - 5.0 * 3600000, endedAt: null,
      durationMs: null, gpuHours: 10.0, ramMiB: 31200, peakRamMiB: 34800, vramMiB: 112000, peakVramMiB: 118500,
      avgUtilization: 84, progress: 0.41, message: 'step 41200/100000 · lr 1.5e-4', tags: ['vit'], agent: 'demo-agent', exitCode: null, pid: 12100,
    },
    {
      id: 'job-103', name: 'eval-mmlu-sweep', project: 'llm-posttrain', status: 'queued', lost: false,
      hostId: 'atlas-01', hostName: 'atlas-01', hostname: 'atlas-01', gpus: [2],
      script: 'eval/run_mmlu.py', command: 'python eval/run_mmlu.py --ckpt latest',
      workdir: '/workspace/llm-posttrain', gitRef: 'main@a84c91f', notes: 'Waiting for SFT checkpoint 3',
      createdAt: startEpoch - 1800000, plannedAt: startEpoch + 3600000, startedAt: null, endedAt: null,
      durationMs: null, gpuHours: null, ramMiB: null, peakRamMiB: null, vramMiB: null, peakVramMiB: null,
      avgUtilization: null, progress: null, message: '', tags: ['eval'], agent: 'demo-agent', exitCode: null, pid: null,
    },
    {
      id: 'job-099', name: 'tokenizer-ablation', project: 'llm-posttrain', status: 'succeeded', lost: false,
      hostId: 'nova-03', hostName: 'nova-03', hostname: 'nova-03', gpus: [0],
      script: 'train_tok.py', command: 'python train_tok.py --vocab 64000',
      workdir: '/workspace/llm-posttrain', gitRef: 'main@77f02aa',
      createdAt: startEpoch - 26 * 3600000, startedAt: startEpoch - 25.5 * 3600000, endedAt: startEpoch - 22.0 * 3600000,
      durationMs: 3.5 * 3600000, gpuHours: 3.5, ramMiB: 14200, peakRamMiB: 18400, vramMiB: 19200, peakVramMiB: 21400,
      avgUtilization: 88, progress: 1, message: 'done · ppl 6.14', tags: ['tokenizer'], agent: 'demo-agent', exitCode: 0, pid: null,
    },
    {
      id: 'job-098', name: 'rlhf-ppo-exp4', project: 'alignment', status: 'failed', lost: false,
      hostId: 'orion-02', hostName: 'orion-02', hostname: 'orion-02', gpus: [2, 3],
      script: 'ppo_train.py', command: 'python ppo_train.py --kl 0.05',
      workdir: '/workspace/alignment', gitRef: 'exp/ppo@9012e4b',
      createdAt: startEpoch - 40 * 3600000, startedAt: startEpoch - 39.8 * 3600000, endedAt: startEpoch - 38.6 * 3600000,
      durationMs: 1.2 * 3600000, gpuHours: 2.4, ramMiB: 28000, peakRamMiB: 32000, vramMiB: 79000, peakVramMiB: 81400,
      avgUtilization: 79, progress: 0.24, message: 'CUDA out of memory', tags: ['ppo'], agent: 'demo-agent', exitCode: 1, pid: null,
    },
  ];

  const jitter = (seed, amp) => Math.round(Math.sin(Date.now() / 4200 + seed * 1.7) * amp);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function buildSnapshot(now = Date.now()) {
    const specMap = new Map(hostSpecs.map((s, idx) => [s[0], { s, idx }]));
    const hosts = devices.map(dev => {
      const entry = specMap.get(dev.id);
      if (!entry) {
        return { id: dev.id, name: dev.name, hostname: dev.name, status: 'waiting', systemStatus: 'waiting', receivedAt: null, gpus: [], jobs: [] };
      }
      const [id, model, count, vram, cores, ram, baseCpu, baseMem, baseDisk] = entry.s;
      const h = entry.idx;
      const percent = clamp(baseCpu + jitter(h + 1, 5), 5, 98);
      const memoryPercent = clamp(baseMem + jitter(h + 9, 2), 10, 95);
      const processes = users.map((username, p) => ({
        username, pid: 12000 + h * 100 + p, name: p === 3 ? 'jupyter' : 'python',
        cpuPercent: Math.max(5, [420, 250, 120, 35][p] + jitter(h * 4 + p, 18)),
        rss: [28, 16, 8, 2][p] * GiB,
      }));
      const gpus = Array.from({ length: count }, (_, i) => {
        const busy = !((h === 1 && i === 3) || (h === 2 && i === 1) || (h === 3 && i === 1));
        const baseUtil = [94, 78, 66, 89][i % 4];
        const util = busy ? clamp(baseUtil + jitter(h * 7 + i * 3, 4), 12, 100) : 0;
        const used = busy ? Math.round(vram * [.78, .62, .44, .83][i % 4]) : 0;
        const limit = h === 2 ? 450 : h === 3 ? 350 : 700;
        const draw = busy ? clamp(Math.round(limit * (0.45 + util / 220)) + jitter(h + i, 9), 80, limit) : 24;
        return {
          uuid: `GPU-demo-${h}-${i}`, index: i, name: model, utilization: util,
          memoryUsed: used, memoryTotal: vram,
          temperature: busy ? clamp(62 + i * 2 + jitter(h + i * 2, 2), 45, 84) : 33,
          powerDraw: draw, powerLimit: limit, processesAvailable: true,
          processes: busy ? [{ pid: 12000 + h * 100 + i, username: users[i % 4], command: 'python', gpuMemory: used }] : [],
        };
      });
      const runningJobs = jobs.filter(j => j.status === 'running' && j.hostId === id);
      return {
        id, name: dev.name, hostname: id, status: 'online', systemStatus: 'online',
        receivedAt: now - 1500, collectedAt: now - 1700, clockSkewSeconds: 0,
        driverVersion: '570.124', agentVersion: '2.1.0', error: null,
        network: [
          { name: 'eno1', up: true, speedMbps: 10000, mac: null, ipv4: [`192.0.2.${11 + h}`], ipv6: [`2001:db8::${11 + h}`] },
          ...(h === 0 ? [{ name: 'ib0', up: true, speedMbps: 200000, mac: null, ipv4: ['198.51.100.21'], ipv6: [] }] : []),
        ],
        gpus, jobs: runningJobs,
        system: {
          error: null, collectedAt: now - 1700, sampleSeconds: 5, processCount: 180 + h * 40, restrictedProcesses: 0,
          cpu: { model: h === 2 ? 'AMD Ryzen 9 7950X' : 'AMD EPYC 9354', physicalCores: cores / 2, logicalCores: cores, percent, perCore: Array.from({ length: cores }, (_, i) => clamp((percent + i * 7 + jitter(i, 4)) % 100, 1, 99)), loadAverage: [percent / 4, percent / 5, percent / 6] },
          memory: { total: ram * GiB, used: ram * GiB * memoryPercent / 100, available: ram * GiB * (100 - memoryPercent) / 100, percent: memoryPercent, free: ram * GiB * .12, cached: ram * GiB * .18, buffers: GiB, shared: .5 * GiB, swapUsed: 0, swapTotal: 8 * GiB, swapPercent: 0 },
          disks: [
            { device: 'nas-01.internal:/volume1/lab', mountpoint: '/mnt/nas/lab', fstype: 'nfs4', kind: 'nas', shared: true, total: 40 * TiB, used: 24.8 * TiB, free: 15.2 * TiB, percent: 62.0, readonly: false },
            ...(h < 2 ? [{ device: '/dev/nvme1n1', mountpoint: '/mnt/ssd', fstype: 'xfs', kind: 'ssd', shared: false, total: 8 * TiB, used: 8 * TiB * (baseDisk - 12) / 100, free: 8 * TiB * (112 - baseDisk) / 100, percent: baseDisk - 12, readonly: false }] : []),
            { device: '/dev/nvme0n1p2', mountpoint: '/', fstype: 'ext4', kind: 'local', shared: false, total: 2 * TiB, used: 2 * TiB * baseDisk / 100, free: 2 * TiB * (100 - baseDisk) / 100, percent: baseDisk, readonly: false },
          ],
          diskError: null,
          diskUsers: [
            { username: 'alice', bytes: 11.4 * TiB, paths: 5, partial: false },
            { username: 'bob', bytes: 7.9 * TiB, paths: 4, partial: false },
            { username: 'charlie', bytes: 4.2 * TiB, paths: 2, partial: true },
            { username: 'erin', bytes: 1.8 * TiB, paths: 2, partial: false },
          ],
          diskUserVolumes: [
            { mountpoint: '/mnt/nas/lab', device: 'nas-01.internal:/volume1/lab', kind: 'nas', shared: true, root: '/mnt/nas/lab', total: 40 * TiB, used: 24.8 * TiB, partial: false, users: [{ username: 'alice', bytes: 9.6 * TiB, paths: 2, partial: false }, { username: 'bob', bytes: 6.8 * TiB, paths: 2, partial: false }, { username: 'charlie', bytes: 3.5 * TiB, paths: 1, partial: false }, { username: 'erin', bytes: 1.6 * TiB, paths: 1, partial: false }] },
            ...(h < 2 ? [{ mountpoint: '/mnt/ssd', device: '/dev/nvme1n1', kind: 'ssd', shared: false, root: '/mnt/ssd', total: 8 * TiB, used: 8 * TiB * (baseDisk - 12) / 100, partial: false, users: h === 0 ? [{ username: 'alice', bytes: 1.8 * TiB, paths: 2, partial: false }, { username: 'bob', bytes: 1.1 * TiB, paths: 1, partial: false }, { username: 'charlie', bytes: 0.7 * TiB, paths: 1, partial: true }] : [{ username: 'bob', bytes: 1.4 * TiB, paths: 1, partial: false }, { username: 'erin', bytes: 0.9 * TiB, paths: 1, partial: false }] }] : []),
            { mountpoint: '/', device: '/dev/nvme0n1p2', kind: 'local', shared: false, root: '/home', total: 2 * TiB, used: 2 * TiB * baseDisk / 100, partial: false, users: [{ username: 'alice', bytes: (0.32 + h * 0.08) * TiB, paths: 1, partial: false }, { username: 'bob', bytes: (0.24 + h * 0.06) * TiB, paths: 1, partial: false }] },
          ],
          diskUsersAt: now - 120000, diskUsersPartial: true, diskUsersScanning: false, diskUsersError: null,
          diskUsersRoots: ['/home', '/mnt/ssd', '/mnt/data_*', '/mnt/nas/*'],
          topCpuProcesses: processes, topMemoryProcesses: processes,
        },
      };
    });
    return { serverTime: now, refreshSeconds: 5, username: 'demo', user: { id: 'demo-admin', username: 'demo', role: 'admin' }, hosts };
  }

  function buildSlurm(now = Date.now()) {
    const sample = Math.floor(now / 60000) * 60000;
    const delta = Math.floor((sample - queueEpoch) / 1000);
    const jobsA = Array.from({ length: 8 }, (_, i) => ({
      jobId: String(8100 + i), username: users[i % 4], partition: i === 6 ? 'interactive' : 'gpu-batch',
      state: i < 3 ? 'PENDING' : 'RUNNING', nodes: i === 5 ? 2 : 1, cpus: 16, memory: '64G',
      elapsed: i < 3 ? '0:00' : '2:15:00', elapsedSeconds: i < 3 ? 0 : 8100 + i * 530 + delta,
      pendingSeconds: i < 3 ? 540 + i * 270 + delta : 120, timeLimit: '1-00:00:00',
      priority: 2000 - i * 100, reason: i < 2 ? 'Resources' : i === 2 ? 'Priority' : 'None',
      tres: 'cpu=16,mem=64G,gres/gpu=2', tresPerJob: 'gres/gpu:2',
    }));
    const fairshare = {
      alice: { account: 'faculty-ml', shares: 100, normShares: 0.25, rawUsage: 4820000, effectvUsage: 0.31, fairshare: 0.52, levelFs: 1.6, runGpuMinutes: 12400, runCpuMinutes: 198000 },
      bob: { account: 'faculty-ml', shares: 100, normShares: 0.25, rawUsage: 9130000, effectvUsage: 0.55, fairshare: 0.44, levelFs: 0.7, runGpuMinutes: 22600, runCpuMinutes: 301000 },
      charlie: { account: 'students', shares: 50, normShares: 0.15, rawUsage: 1200000, effectvUsage: 0.09, fairshare: 0.91, levelFs: 3.2, runGpuMinutes: 3200, runCpuMinutes: 64000 },
      erin: { account: 'students', shares: 50, normShares: 0.15, rawUsage: 2300000, effectvUsage: 0.14, fairshare: 0.78, levelFs: 2.1, runGpuMinutes: 6100, runCpuMinutes: 88000 },
    };
    const fsUsers = users.map(username => {
      const mine = jobsA.filter(j => j.state === 'RUNNING' && j.username === username);
      return { username, ...fairshare[username], runningJobs: mine.length, runningCpus: mine.reduce((n, j) => n + j.cpus, 0), runningGpus: mine.length * 2 };
    });
    const jobsB = Array.from({ length: 3 }, (_, i) => ({
      jobId: String(9200 + i), username: users[(i + 1) % 4], partition: 'cpu-batch',
      state: i < 2 ? 'RUNNING' : 'PENDING', nodes: 1, cpus: 32, memory: '128G',
      elapsed: i < 2 ? '1:05:00' : '0:00', elapsedSeconds: i < 2 ? 3900 + i * 120 + delta : 0,
      pendingSeconds: i < 2 ? 0 : 300 + i * 60 + delta, timeLimit: '2-00:00:00',
      priority: 1500 - i * 100, reason: i < 2 ? 'None' : 'Resources', tres: 'cpu=32,mem=128G', tresPerJob: 'cpu=32',
    }));
    const usersB = [
      { username: 'alice', account: 'research', shares: 1, normShares: 0.5, rawUsage: 820000, effectvUsage: 0.6, fairshare: 0.5, levelFs: 1.1, runGpuMinutes: 0, runCpuMinutes: 3900, runningJobs: 1, runningCpus: 32, runningGpus: 0 },
      { username: 'bob', account: 'research', shares: 1, normShares: 0.5, rawUsage: 410000, effectvUsage: 0.4, fairshare: 0.8, levelFs: 1.9, runGpuMinutes: 0, runCpuMinutes: 1200, runningJobs: 1, runningCpus: 32, runningGpus: 0 },
    ];
    const presets = {
      'demo-cluster': { jobs: jobsA, counts: { running: 5, pending: 3, other: 0, visible: 8 }, users: fsUsers, partitions: [{ name: 'gpu-batch', availability: 'up', nodes: 6, state: 'mix' }, { name: 'gpu-batch', availability: 'up', nodes: 2, state: 'idle' }, { name: 'interactive', availability: 'up', nodes: 1, state: 'idle' }] },
      'demo-cluster-b': { jobs: jobsB, counts: { running: 2, pending: 1, other: 0, visible: 3 }, users: usersB, partitions: [{ name: 'cpu-batch', availability: 'up', nodes: 12, state: 'mix' }] },
    };
    return {
      serverTime: now,
      sources: slurmList.map(s => ({
        ...s, visibility: 'account-visible', status: presets[s.id] ? 'online' : 'waiting',
        receivedAt: presets[s.id] ? sample : null, jobSampledAt: presets[s.id] ? sample : null,
        lastSuccessfulAt: presets[s.id] ? sample : null, error: null, warning: null, usersWarning: null,
        ...(presets[s.id] || { jobs: [], counts: null, users: [], partitions: [] }),
      })),
    };
  }

  function buildCustom(now = Date.now()) {
    const job = (id, name, partition, state, seconds, node) => ({ id, name, partition, state, elapsed: seconds, node });
    const presets = {
      'custom-demo-portal': {
        status: 'ok', receivedAt: now - 12000, intervalSeconds: 60, title: 'Example portal (synthetic)',
        metrics: [
          { key: 'running', label: 'Running', value: 2, tone: 'good' },
          { key: 'queued', label: 'Queued', value: 1, tone: 'warn' },
          { key: 'gpus', label: 'GPUs in use', value: 6, max: 8, tone: 'good' },
          { key: 'credit', label: 'Credit used', value: 41.75, unit: 'USD', tone: 'info' },
        ],
        tables: [
          {
            key: 'active', title: 'Active jobs', total: 3,
            columns: [{ key: 'id', label: 'Job' }, { key: 'name', label: 'Name' }, { key: 'partition', label: 'Partition' }, { key: 'state', label: 'State', type: 'state' }, { key: 'elapsed', label: 'Elapsed', type: 'duration' }, { key: 'node', label: 'Node' }],
            rows: [job('91024', 'vit-pretrain', 'a100', 'RUNNING', 15840, 'node-07'), job('91031', 'ablation-lr', 'a100', 'RUNNING', 2210, 'node-03'), job('91040', 'eval-sweep', 'a100_80', 'PENDING', 0, null)],
          },
        ],
      },
      'custom-demo-colab': {
        status: 'ok', receivedAt: now - 18000, intervalSeconds: 60, title: 'Google Colab · 2 accounts (synthetic)',
        metrics: [
          { key: 'total_balance', label: 'Total Balance', value: 96.4, unit: 'CU', tone: 'info' },
          { key: 'total_rate', label: 'Burn Rate', value: 11.77, unit: 'CU/h', tone: 'warn' },
          { key: 'active_runtimes', label: 'Active Runtimes', value: 1, tone: 'good' },
          { key: 'busy_tasks', label: 'Running Tasks', value: 1, tone: 'good' },
        ],
        tables: [
          {
            key: 'accounts', title: 'Accounts', total: 2,
            columns: [{ key: 'account', label: 'Account' }, { key: 'tier', label: 'Tier' }, { key: 'balance', label: 'Balance (CU)', type: 'number' }, { key: 'rate', label: 'Rate (CU/h)', type: 'number' }, { key: 'state', label: 'State', type: 'state' }],
            rows: [
              { account: 'Main (Pro+)', tier: 'Pro+', balance: 82.2, rate: 11.77, state: 'ONLINE' },
              { account: 'Backup (Pro)', tier: 'Pro', balance: 14.2, rate: 0, state: 'ONLINE' },
            ],
          },
          {
            key: 'runtimes', title: 'Active Runtimes', total: 1,
            columns: [{ key: 'account', label: 'Account' }, { key: 'accelerator', label: 'Hardware' }, { key: 'gpu_util', label: 'GPU' }, { key: 'vram', label: 'VRAM' }, { key: 'tasks', label: 'Notebook' }, { key: 'state', label: 'State', type: 'state' }],
            rows: [
              { account: 'Main', accelerator: 'A100-40GB · High-RAM', gpu_util: `${clamp(86 + jitter(5, 4), 60, 99)}%`, vram: '28.4 / 40.0 GB', tasks: 'finetune_lora.ipynb', state: 'RUNNING' },
            ],
          },
        ],
      },
      'custom-demo-backup': {
        status: 'warning', receivedAt: now - 45000, intervalSeconds: 300,
        message: 'Last run copied 98% of files; 3 were locked.',
        metrics: [
          { key: 'size', label: 'Copied', value: 1.82, unit: 'TB', tone: 'info' },
          { key: 'files', label: 'Skipped files', value: 3, tone: 'warn' },
        ],
        tables: [],
      },
    };
    return {
      serverTime: now,
      sources: customList.map(s => ({
        id: s.id, name: s.name,
        ...(presets[s.id] || { status: 'waiting', receivedAt: null, intervalSeconds: 60, metrics: [], tables: [] }),
      })),
    };
  }

  function buildQuotas(now = Date.now()) {
    const h5 = 18000, d7 = 604800;
    const presets = {
      'quota-ag-1': {
        provider: 'antigravity', plan: 'Ultra', account: 'main@example.test', status: 'ok', receivedAt: now - 15000, intervalSeconds: 120,
        windows: [
          { key: 'gemini_pro', label: '5h Session', detail: 'Gemini Pro', usedPercent: clamp(42 + jitter(1, 3), 5, 99), windowSeconds: h5, resetsAt: now + Math.round(h5 * 0.42 * 1000) },
          { key: 'weekly', label: 'Weekly', usedPercent: 54, windowSeconds: d7, resetsAt: now + Math.round(d7 * 0.38 * 1000) },
        ],
        cost: { todayUsd: 4.8, monthUsd: 62.4, tokensToday: 2450000 },
      },
      'quota-ag-2': {
        provider: 'antigravity', plan: 'Pro', account: 'work@example.test', status: 'ok', receivedAt: now - 22000, intervalSeconds: 120,
        windows: [
          { key: 'gemini_pro', label: '5h Session', detail: 'Gemini Pro', usedPercent: clamp(78 + jitter(2, 2), 10, 99), windowSeconds: h5, resetsAt: now + Math.round(h5 * 0.56 * 1000) },
          { key: 'weekly', label: 'Weekly', usedPercent: 31, windowSeconds: d7, resetsAt: now + Math.round(d7 * 0.45 * 1000) },
        ],
        cost: { todayUsd: 2.1, monthUsd: 19.8, tokensToday: 980000 },
      },
      'quota-codex': {
        provider: 'codex', plan: 'Pro', account: 'dev@example.test', status: 'ok', receivedAt: now - 18000, intervalSeconds: 120,
        windows: [
          { key: 'session_5h', label: '5h Window', usedPercent: clamp(61 + jitter(3, 2), 5, 99), windowSeconds: h5, resetsAt: now + Math.round(h5 * 0.36 * 1000) },
          { key: 'weekly', label: 'Weekly', usedPercent: 48, windowSeconds: d7, resetsAt: now + Math.round(d7 * 0.52 * 1000) },
        ],
        credits: { used: 18.5, limit: 50, unit: 'USD' },
      },
      'quota-claude': {
        provider: 'claude', plan: 'Max 20x', account: 'dev@example.test', status: 'ok', receivedAt: now - 10000, intervalSeconds: 120,
        windows: [
          { key: 'session_5h', label: '5h Session', usedPercent: clamp(86 + jitter(4, 2), 10, 99), windowSeconds: h5, resetsAt: now + Math.round(h5 * 0.48 * 1000) },
          { key: 'weekly_all', label: 'Weekly (All)', usedPercent: 69, windowSeconds: d7, resetsAt: now + Math.round(d7 * 0.41 * 1000) },
          { key: 'weekly_sonnet', label: 'Weekly (Sonnet)', usedPercent: 34, windowSeconds: d7, resetsAt: now + Math.round(d7 * 0.41 * 1000) },
        ],
        cost: { todayUsd: 7.9, monthUsd: 118.2, tokensToday: 4120000 },
      },
    };
    return {
      serverTime: now,
      sources: quotaList.map(s => ({
        id: s.id, name: s.name,
        ...(presets[s.id] || { provider: 'custom', status: 'waiting', receivedAt: null, intervalSeconds: 120, windows: [] }),
      })),
    };
  }

  function buildQuotaHistory(sourceId, days = 7) {
    const now = Date.now();
    const n = 48;
    const step = (days * 86400000) / (n - 1);
    const makeSeries = (key, label, cycleSteps, bias) => {
      const points = [];
      let peak = 0, resets = 0;
      for (let i = 0; i < n; i++) {
        const ts = Math.round(now - (n - 1 - i) * step);
        const phase = (i % cycleSteps) / cycleSteps;
        const expected = Math.round(phase * 100);
        const used = clamp(Math.round(expected * bias + Math.sin(i * 0.7) * 8), 2, 98);
        if (used > peak) peak = used;
        if (i > 0 && points[i - 1].usedPercent - used >= 15) resets++;
        points.push({ ts, usedPercent: used, expectedPercent: expected, resetsAt: ts + 3600000 });
      }
      return { key, label, peakUsedPercent: peak, resets, points };
    };
    return {
      sourceId, days, retentionDays: 90,
      windows: [
        makeSeries('session_5h', '5h Session', 10, sourceId === 'quota-claude' ? 1.15 : 0.85),
        makeSeries('weekly', 'Weekly', 36, 0.92),
      ],
    };
  }

  function buildHistory(params) {
    const today = new Date().toISOString().slice(0, 10);
    const daysCount = Math.min(365, Math.max(7, Number(params.get('days') || 30)));
    const selectedHosts = (params.get('hosts') || params.get('host') || '').split(',').filter(Boolean);
    const activeHosts = selectedHosts.length ? hostSpecs.filter(s => selectedHosts.includes(s[0])) : hostSpecs;
    const gpusTotal = activeHosts.reduce((n, s) => n + s[2], 0) || 1;
    const daily = [];
    for (let i = daysCount - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      const wave = 58 + Math.round(Math.sin(i * 0.45) * 18 + Math.cos(i * 0.2) * 8);
      const util = clamp(wave, 22, 92);
      const mem = clamp(util - 6 + (i % 7), 18, 90);
      const observed = +(gpusTotal * (i === 0 ? 14.5 : 23.6)).toFixed(1);
      const weighted = +(observed * util / 100).toFixed(1);
      daily.push({ day: d, avgUtilization: util, memoryPercent: mem, gpuHours: weighted, observedGpuHours: observed });
    }
    const devicesRank = activeHosts.flatMap(([id, model, count], hi) =>
      Array.from({ length: count }, (_, i) => {
        const obs = +(daysCount * 22.8).toFixed(1);
        const avg = clamp(82 - hi * 11 - i * 4, 24, 91);
        return { hostId: id, hostName: id, gpuIndex: i, gpuName: model, avgUtilization: avg, observedGpuHours: obs, gpuHours: +(obs * avg / 100).toFixed(1) };
      })
    ).sort((a, b) => b.gpuHours - a.gpuHours);
    const usersRank = [
      { username: 'alice', gpuHours: +(daysCount * 14.2).toFixed(1), vramGibHours: +(daysCount * 740).toFixed(0) },
      { username: 'bob', gpuHours: +(daysCount * 11.6).toFixed(1), vramGibHours: +(daysCount * 580).toFixed(0) },
      { username: 'charlie', gpuHours: +(daysCount * 6.4).toFixed(1), vramGibHours: +(daysCount * 240).toFixed(0) },
      { username: 'erin', gpuHours: +(daysCount * 3.9).toFixed(1), vramGibHours: +(daysCount * 110).toFixed(0) },
    ];
    const totalObs = +daily.reduce((s, d) => s + d.observedGpuHours, 0).toFixed(1);
    const totalWeighted = +daily.reduce((s, d) => s + d.gpuHours, 0).toFixed(1);
    const avgUtil = totalObs ? +(totalWeighted / totalObs * 100).toFixed(1) : 0;
    const avgMem = daily.length ? +(daily.reduce((s, d) => s + d.memoryPercent, 0) / daily.length).toFixed(1) : 0;
    return {
      from: daily[0]?.day || today, to: daily[daily.length - 1]?.day || today,
      hosts: devices.map(d => ({ id: d.id, name: d.name })),
      summary: { avgUtilization: avgUtil, memoryPercent: avgMem, gpuHours: totalWeighted, observedGpuHours: totalObs, activeUsers: usersRank.length },
      quality: { utilHours: totalObs, processHours: +(totalObs * 0.96).toFixed(1) },
      retention: { minuteDays: 30, dailyDays: 365 },
      daily, devices: devicesRank, users: usersRank,
    };
  }

  function jsonResponse(body, status = 200) {
    return Promise.resolve(new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }));
  }

  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input?.url || '';
    const parsed = new URL(rawUrl, window.location.href);
    const path = parsed.pathname;
    const method = (init.method || 'GET').toUpperCase();

    if (!path.startsWith('/api/')) return origFetch(input, init);

    let body = {};
    if (init.body && typeof init.body === 'string') {
      try { body = JSON.parse(init.body); } catch {}
    }

    if (path === '/api/snapshot') return jsonResponse(buildSnapshot());
    if (path === '/api/slurm') return jsonResponse(buildSlurm());
    if (path === '/api/custom') return jsonResponse(buildCustom());
    if (path === '/api/quotas') return jsonResponse(buildQuotas());
    if (path === '/api/quotas/history') return jsonResponse(buildQuotaHistory(parsed.searchParams.get('source') || 'quota-ag-1', Number(parsed.searchParams.get('days') || 7)));
    if (path === '/api/history') return jsonResponse(buildHistory(parsed.searchParams));
    if (path === '/api/logout') return jsonResponse({ ok: true });

    if (path === '/api/jobs') {
      const state = parsed.searchParams.get('state') || 'all';
      const q = (parsed.searchParams.get('q') || '').toLowerCase();
      const proj = parsed.searchParams.get('project') || '';
      const filtered = jobs.filter(j => {
        if (state === 'running' && j.status !== 'running') return false;
        if (state === 'queued' && j.status !== 'queued') return false;
        if (state === 'finished' && !['succeeded', 'failed', 'cancelled'].includes(j.status)) return false;
        if (proj && j.project !== proj) return false;
        if (q && !`${j.name} ${j.project || ''} ${j.script || ''} ${j.hostName || ''}`.toLowerCase().includes(q)) return false;
        return true;
      });
      const summary = {
        running: jobs.filter(j => j.status === 'running').length,
        queued: jobs.filter(j => j.status === 'queued').length,
        finished: jobs.filter(j => ['succeeded', 'failed', 'cancelled'].includes(j.status)).length,
        gpuHours: jobs.reduce((s, j) => s + (j.gpuHours || 0), 0),
        projects: [...new Set(jobs.map(j => j.project).filter(Boolean))],
      };
      return jsonResponse({ serverTime: Date.now(), jobs: filtered, next: null, summary });
    }
    if (path.startsWith('/api/jobs/')) {
      const parts = path.split('/');
      const id = parts[3];
      if (parts[4] === 'cancel' && method === 'POST') {
        const j = jobs.find(x => x.id === id);
        if (j) j.status = 'cancelled';
        return jsonResponse({ ok: true });
      }
      if (method === 'DELETE') {
        jobs = jobs.filter(x => x.id !== id);
        return jsonResponse({ ok: true });
      }
      const j = jobs.find(x => x.id === id);
      return j ? jsonResponse({ job: j }) : jsonResponse({ error: 'Not found' }, 404);
    }

    // Devices / Management page mock endpoints
    if (path === '/api/me') return jsonResponse({ user: { id: 'demo-admin', username: 'demo', role: 'admin' }, origin: window.location.origin });
    if (path === '/api/devices') {
      if (method === 'POST') {
        const name = String(body.name || 'gpu-node').trim().slice(0, 60);
        const id = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-') + '-' + Math.floor(Math.random() * 90 + 10);
        devices.push({ id, name });
        return jsonResponse({ device: { id, name }, command: `# Demo only (no live hub)\ncurl -fsSL https://example.invalid/install/${id} | python3` }, 201);
      }
      const snap = buildSnapshot();
      return jsonResponse({ devices: snap.hosts.map(h => ({ id: h.id, name: h.name, status: h.status, receivedAt: h.receivedAt, gpuCount: h.gpus.length, gpuModels: [...new Set(h.gpus.map(g => g.name))] })) });
    }
    if (path.startsWith('/api/devices/')) {
      const id = decodeURIComponent(path.split('/')[3]);
      if (method === 'DELETE') { devices = devices.filter(d => d.id !== id); return jsonResponse({ ok: true }); }
      if (method === 'PATCH') { const d = devices.find(x => x.id === id); if (d && body.name) d.name = String(body.name).slice(0, 60); return jsonResponse({ ok: true }); }
      return jsonResponse({ command: `# Demo recovery command for ${id}` });
    }
    if (path === '/api/custom-sources') {
      if (method === 'POST') {
        const name = String(body.name || 'Custom').trim().slice(0, 80);
        const id = 'custom-' + Date.now();
        customList.push({ id, name });
        return jsonResponse({ source: { id, name, token: 'gct_demo_preview_token_not_real_0000000000000', ingestUrl: 'https://demo.invalid/api/custom/ingest' } }, 201);
      }
      const c = buildCustom();
      return jsonResponse({ sources: c.sources.map(s => ({ id: s.id, name: s.name, status: s.status, receivedAt: s.receivedAt })) });
    }
    if (path.startsWith('/api/custom-sources/')) {
      const id = decodeURIComponent(path.split('/')[3]);
      if (method === 'DELETE') { customList = customList.filter(s => s.id !== id); return jsonResponse({ ok: true }); }
      if (method === 'PATCH') { const s = customList.find(x => x.id === id); if (s && body.name) s.name = String(body.name).slice(0, 80); return jsonResponse({ ok: true }); }
      return jsonResponse({ token: 'gct_demo_rotated_token_not_real_0000000000000', ingestUrl: 'https://demo.invalid/api/custom/ingest' });
    }
    if (path === '/api/quota-sources') {
      if (method === 'POST') {
        const name = String(body.name || 'Subscription').trim().slice(0, 80);
        const id = 'quota-' + Date.now();
        quotaList.push({ id, name });
        return jsonResponse({ source: { id, name, token: 'gqt_demo_preview_token_not_real_0000000000000' }, ingestUrl: 'https://demo.invalid/api/quotas/ingest' }, 201);
      }
      const q = buildQuotas();
      return jsonResponse({ sources: q.sources.map(s => ({ id: s.id, name: s.name, prefix: 'gqt_demo01', provider: s.provider, plan: s.plan, status: s.status === 'ok' ? 'online' : s.status, receivedAt: s.receivedAt })), ingestUrl: 'https://demo.invalid/api/quotas/ingest' });
    }
    if (path.startsWith('/api/quota-sources/')) {
      const id = decodeURIComponent(path.split('/')[3]);
      if (method === 'DELETE') { quotaList = quotaList.filter(s => s.id !== id); return jsonResponse({ ok: true }); }
      if (method === 'PATCH') { const s = quotaList.find(x => x.id === id); if (s && body.name) s.name = String(body.name).slice(0, 80); return jsonResponse({ ok: true }); }
      return jsonResponse({ source: { id, name: id, token: 'gqt_demo_rotated_token_not_real_0000000000000' }, ingestUrl: 'https://demo.invalid/api/quotas/ingest' });
    }
    if (path === '/api/slurm-sources') {
      if (method === 'POST') {
        const id = 'slurm-' + Date.now();
        slurmList.push({ id, name: body.name || 'Demo Slurm', collectorUser: body.collectorUser || 'demo', scope: body.scope || 'visible', intervalSeconds: 60 });
        return jsonResponse({ source: { id }, command: `# Demo Slurm installer (nonfunctional)` }, 201);
      }
      const s = buildSlurm();
      return jsonResponse({ sources: s.sources.map(x => ({ id: x.id, name: x.name, collectorUser: x.collectorUser, scope: x.scope, status: x.status, receivedAt: x.receivedAt })) });
    }
    if (path.startsWith('/api/slurm-sources/')) {
      const id = decodeURIComponent(path.split('/')[3]);
      if (method === 'DELETE') { slurmList = slurmList.filter(s => s.id !== id); return jsonResponse({ ok: true }); }
      return jsonResponse({ ok: true });
    }
    if (path === '/api/job-tokens') {
      if (method === 'POST') {
        const tok = { id: 'tok-' + Date.now(), name: body.name || 'agent', prefix: 'gjt_demo', scope: 'write', createdAt: Date.now(), lastUsedAt: null };
        jobTokens.push(tok);
        return jsonResponse({ token: 'gjt_demo_preview_token_not_real', item: tok }, 201);
      }
      return jsonResponse({ tokens: jobTokens, skillUrl: 'https://demo.invalid/skill' });
    }
    if (path.startsWith('/api/job-tokens/')) {
      const id = decodeURIComponent(path.split('/')[3]);
      jobTokens = jobTokens.filter(t => t.id !== id);
      return jsonResponse({ ok: true });
    }
    if (path === '/api/users') {
      return jsonResponse({ users: userList });
    }
    if (path === '/api/admin/inventory') {
      const snap = buildSnapshot();
      return jsonResponse({ devices: snap.hosts.map(h => ({ id: h.id, name: h.name, owner: 'demo', gpuModels: [...new Set(h.gpus.map(g => g.name))] })) });
    }

    return jsonResponse({ ok: true });
  };

  window.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('#logout,#sign-out,[data-install-app]').forEach(el => { el.hidden = true; });
  });
})();
