// Entirely invented examples. No machine discovery, subprocesses or real metrics.
const GiB=1024**3;
const TiB=1024**4;
const queueEpoch=Math.floor(Date.now()/60000)*60000;
const specs=[['atlas-01','NVIDIA H100 80GB HBM3',4,81920,64,512],['orion-02','NVIDIA A100-SXM4-80GB',4,81920,48,256],['nova-03','NVIDIA RTX 4090',2,24576,32,128]];
const users=['alice','bob','charlie','erin'];
export function snapshot(now=Date.now()){
 const hosts=specs.map(([id,model,count,vram,cores,ram],h)=>{
  const processes=users.map((username,p)=>({username,pid:12000+h*100+p,name:p===3?'jupyter':'python',cpuPercent:[420,250,120,35][p],rss:[28,16,8,2][p]*GiB}));
  const percent=[72,48,23][h],memoryPercent=[62,44,31][h];
  return {id,name:id,hostname:id,status:'online',systemStatus:'online',receivedAt:now-2000,collectedAt:now-2200,clockSkewSeconds:0,driverVersion:'570.00',agentVersion:'1.4.0',error:null,
   network:[{name:'eno1',up:true,speedMbps:10000,mac:null,ipv4:[`192.0.2.${11+h}`],ipv6:[`2001:db8::${11+h}`]},...(h===0?[{name:'ib0',up:true,speedMbps:null,mac:null,ipv4:['198.51.100.21'],ipv6:[]}]:[])],
   gpus:Array.from({length:count},(_,i)=>{const busy=!(h===1&&i===3||h===2&&i===1),used=busy?Math.round(vram*[.78,.62,.44,.83][i%4]):0;return {uuid:`GPU-demo-${h}-${i}`,index:i,name:model,utilization:busy?[94,78,66,89][i%4]:0,memoryUsed:used,memoryTotal:vram,temperature:busy?62+i*2:33,powerDraw:busy?280+i*12:24,powerLimit:h===2?450:350,processesAvailable:true,processes:busy?[{pid:12000+h*100+i,username:users[i%4],command:'python',gpuMemory:used}]:[]};}),
   system:{error:null,collectedAt:now-2200,sampleSeconds:5,processCount:180+h*40,restrictedProcesses:0,cpu:{model:h===2?'AMD Ryzen 9 7950X':'AMD EPYC 9354',physicalCores:cores/2,logicalCores:cores,percent,perCore:Array.from({length:cores},(_,i)=>(percent+i*7)%100),loadAverage:[percent/4,percent/5,percent/6]},memory:{total:ram*GiB,used:ram*GiB*memoryPercent/100,available:ram*GiB*(100-memoryPercent)/100,percent:memoryPercent,free:ram*GiB*.12,cached:ram*GiB*.18,buffers:GiB,shared:.5*GiB,swapUsed:0,swapTotal:8*GiB,swapPercent:0},disks:[
     {device:'nas-01.internal:/volume1/lab',mountpoint:'/mnt/nas/lab',fstype:'nfs4',kind:'nas',shared:true,total:40*TiB,used:24.8*TiB,free:15.2*TiB,percent:62.0,readonly:false},
     ...(h<2?[{device:'/dev/nvme1n1',mountpoint:'/mnt/ssd',fstype:'xfs',kind:'ssd',shared:false,total:8*TiB,used:8*TiB*[54,37][h]/100,free:8*TiB*(100-[54,37][h])/100,percent:[54,37][h],readonly:false}]:[]),
     {device:'/dev/nvme0n1p2',mountpoint:'/',fstype:'ext4',kind:'local',shared:false,total:2*TiB,used:2*TiB*[68,42,81][h]/100,free:2*TiB*(100-[68,42,81][h])/100,percent:[68,42,81][h],readonly:false}
   ],diskError:null,diskUsers:[{username:'alice',bytes:11.4*TiB,paths:5,partial:false},{username:'bob',bytes:7.9*TiB,paths:4,partial:false},{username:'charlie',bytes:4.2*TiB,paths:2,partial:true},{username:'erin',bytes:1.8*TiB,paths:2,partial:false}],diskUserVolumes:[
     {mountpoint:'/mnt/nas/lab',device:'nas-01.internal:/volume1/lab',kind:'nas',shared:true,root:'/mnt/nas/lab',total:40*TiB,used:24.8*TiB,partial:false,users:[{username:'alice',bytes:9.6*TiB,paths:2,partial:false},{username:'bob',bytes:6.8*TiB,paths:2,partial:false},{username:'charlie',bytes:3.5*TiB,paths:1,partial:false},{username:'erin',bytes:1.6*TiB,paths:1,partial:false}]},
     ...(h<2?[{mountpoint:'/mnt/ssd',device:'/dev/nvme1n1',kind:'ssd',shared:false,root:'/mnt/ssd',total:8*TiB,used:8*TiB*[54,37][h]/100,partial:false,users:h===0?[{username:'alice',bytes:1.8*TiB,paths:2,partial:false},{username:'bob',bytes:1.1*TiB,paths:1,partial:false},{username:'charlie',bytes:0.7*TiB,paths:1,partial:true}]:[{username:'bob',bytes:1.4*TiB,paths:1,partial:false},{username:'erin',bytes:0.9*TiB,paths:1,partial:false}]}]:[]),
     {mountpoint:'/',device:'/dev/nvme0n1p2',kind:'local',shared:false,root:'/home',total:2*TiB,used:2*TiB*[68,42,81][h]/100,partial:false,users:[{username:'alice',bytes:(0.32+h*0.1)*TiB,paths:1,partial:false},{username:'bob',bytes:(0.24+h*0.08)*TiB,paths:1,partial:false}]}
   ],diskUsersAt:now-120000,diskUsersPartial:true,diskUsersScanning:false,diskUsersError:null,diskUsersRoots:['/home','/mnt/ssd','/mnt/data_*','/mnt/nas/*'],topCpuProcesses:processes,topMemoryProcesses:processes}}
 });return {serverTime:now,username:'demo',hosts};
}
export function queue(now=Date.now()){
 const sample=Math.floor(now/60000)*60000,delta=Math.floor((sample-queueEpoch)/1000);
 const jobs=Array.from({length:8},(_,i)=>({jobId:String(8100+i),username:users[i%4],partition:i===6?'interactive':'gpu-batch',state:i<3?'PENDING':'RUNNING',nodes:i===5?2:1,cpus:16,memory:'64G',elapsed:i<3?'0:00':'2:15:00',elapsedSeconds:i<3?0:8100+i*530+delta,pendingSeconds:i<3?540+i*270+delta:120,timeLimit:'1-00:00:00',priority:2000-i*100,reason:i<2?'Resources':i===2?'Priority':'None',tres:'cpu=16,mem=64G,gres/gpu=2',tresPerJob:'gres/gpu:2'}));
 const fairshare={alice:{account:'faculty-ml',shares:100,normShares:0.25,rawUsage:4820000,effectvUsage:0.31,fairshare:0.52,levelFs:1.6,runGpuMinutes:12400,runCpuMinutes:198000},bob:{account:'faculty-ml',shares:100,normShares:0.25,rawUsage:9130000,effectvUsage:0.55,fairshare:0.44,levelFs:0.7,runGpuMinutes:22600,runCpuMinutes:301000},charlie:{account:'students',shares:50,normShares:0.15,rawUsage:1200000,effectvUsage:0.09,fairshare:0.91,levelFs:3.2,runGpuMinutes:3200,runCpuMinutes:64000},erin:{account:'students',shares:50,normShares:0.15,rawUsage:2300000,effectvUsage:0.14,fairshare:0.78,levelFs:2.1,runGpuMinutes:6100,runCpuMinutes:88000}};
 const fsUsers=users.map(username=>{const mine=jobs.filter(j=>j.state==='RUNNING'&&j.username===username);return {username,...fairshare[username],runningJobs:mine.length,runningCpus:mine.reduce((n,j)=>n+j.cpus,0),runningGpus:mine.reduce((n,j)=>n+2,0)};});
 const secondJobs=Array.from({length:3},(_,i)=>({jobId:String(9200+i),username:users[(i+1)%4],partition:'cpu-batch',state:i<2?'RUNNING':'PENDING',nodes:1,cpus:32,memory:'128G',elapsed:i<2?'1:05:00':'0:00',elapsedSeconds:i<2?3900+i*120:0,pendingSeconds:i<2?0:300+i*60,timeLimit:'2-00:00:00',priority:1500-i*100,reason:i<2?'None':'Resources',tres:'cpu=32,mem=128G',tresPerJob:'cpu=32'}));
 const secondUsers=[{username:'alice',account:'research',shares:1,normShares:0.5,rawUsage:820000,effectvUsage:0.6,fairshare:0.5,levelFs:1.1,runGpuMinutes:0,runCpuMinutes:3900,runningJobs:1,runningCpus:32,runningGpus:0},{username:'bob',account:'research',shares:1,normShares:0.5,rawUsage:410000,effectvUsage:0.4,fairshare:0.8,levelFs:1.9,runGpuMinutes:0,runCpuMinutes:1200,runningJobs:1,runningCpus:32,runningGpus:0}];
 return {serverTime:now,sources:[
  {id:'demo-cluster',name:'Aurora Research · Demo cluster',collectorUser:'demo',scope:'visible',visibility:'account-visible',intervalSeconds:60,status:'online',receivedAt:sample,jobSampledAt:sample,lastSuccessfulAt:sample,error:null,warning:null,jobs,counts:{running:5,pending:3,other:0,visible:8},users:fsUsers,usersWarning:null,partitions:[{name:'gpu-batch',availability:'up',nodes:6,state:'mix'},{name:'gpu-batch',availability:'up',nodes:2,state:'idle'},{name:'interactive',availability:'up',nodes:1,state:'idle'}]},
  {id:'demo-cluster-b',name:'Borealis · Demo cluster B',collectorUser:'demo',scope:'mine',visibility:'account-visible',intervalSeconds:60,status:'online',receivedAt:sample,jobSampledAt:sample,lastSuccessfulAt:sample,error:null,warning:null,jobs:secondJobs,counts:{running:2,pending:1,other:0,visible:3},users:secondUsers,usersWarning:null,partitions:[{name:'cpu-batch',availability:'up',nodes:12,state:'mix'}]}
 ]};
}

// Synthetic custom-source snapshots: an invented HPC portal pushed by a user script.
export function customSources(now=Date.now()){
  const job=(id,name,partition,state,seconds,node)=>({id,name,partition,state,elapsed:seconds,node});
  return {serverTime:now,sources:[
    {id:'custom-demo-portal',name:'Campus HPC portal',status:'online',receivedAt:now-12000,intervalSeconds:60,title:'Example portal (synthetic)',
      metrics:[{key:'running',label:'Running',value:2,tone:'good'},{key:'queued',label:'Queued',value:1,tone:'warn'},
        {key:'gpus',label:'GPUs in use',value:6,max:8,tone:'good'},{key:'credit',label:'Credit used',value:41.75,unit:'USD',tone:'info'},
        {key:'session',label:'Session left',value:19.5,unit:'h',max:24,tone:'info'}],
      tables:[{key:'active',title:'Active jobs',total:3,columns:[{key:'id',label:'Job'},{key:'name',label:'Name'},{key:'partition',label:'Partition'},{key:'state',label:'State',type:'state'},{key:'elapsed',label:'Elapsed',type:'duration'},{key:'node',label:'Node'}],
        rows:[job('91024','vit-pretrain','a100','RUNNING',15840,'node-07'),job('91031','ablation-lr','a100','RUNNING',2210,'node-03'),job('91040','eval-sweep','a100_80','PENDING',0,null)]},
       {key:'recent',title:'Recent jobs',total:24,columns:[{key:'id',label:'Job'},{key:'name',label:'Name'},{key:'state',label:'State',type:'state'},{key:'elapsed',label:'Elapsed',type:'duration'}],
        rows:[job('90988','vit-pretrain','a100','COMPLETED',86100),job('90950','tokenizer-test','a100','FAILED',95),job('90911','eval-sweep','a100','TIMEOUT',21600),job('90874','ablation-wd','a100','CANCELLED',640)]}]},
    {id:'custom-demo-backup',name:'Nightly backup',status:'warning',receivedAt:now-95000,intervalSeconds:300,message:'Last run copied 98% of files; 3 were locked.',
      metrics:[{key:'size',label:'Copied',value:1.82,unit:'TB',tone:'info'},{key:'files',label:'Skipped files',value:3,tone:'warn'}],tables:[]}
  ]};
}
