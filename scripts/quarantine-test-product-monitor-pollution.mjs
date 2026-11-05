import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataDir=path.resolve(process.env.COMPETITOR_WORKFLOW_DATA_DIR||path.join(rootDir,"workflow-data"));
const monitorFile=path.join(dataDir,"product-monitors.json");
const jobsDir=path.join(dataDir,"codex-product-monitor-jobs");
const apply=process.argv.includes("--apply");
const pollutionStart="2026-09-03T03:30:00.000Z";
const pollutionEnd="2026-09-03T05:15:00.000Z";
const fixtureName="本地档案名称";
const fixtureImage="data:image/png;base64,AA==";
const directFixtureMonitorIds=new Set([
  "pm_hybrid_jobs",
  "pm_test",
  "pm_retry_partial",
  "pm_scheduled_partial",
  "pm_resume_export",
  "pm_cap_policy",
  "pm_enqueue_race",
]);

const inPollutionWindow=value=>{
  const timestamp=String(value||"");
  return timestamp>=pollutionStart&&timestamp<=pollutionEnd;
};

const monitors=JSON.parse(await readFile(monitorFile,"utf8"));
const pollutedMonitors=monitors.filter(monitor=>
  inPollutionWindow(monitor.createdAt)&&
  String(monitor.product?.name||monitor.name||"").trim()===fixtureName&&
  String(monitor.product?.imageUrl||"").trim()===fixtureImage,
);
const pollutedMonitorIds=new Set(pollutedMonitors.map(monitor=>monitor.id));
const retainedMonitorIds=new Set(monitors.filter(monitor=>!pollutedMonitorIds.has(monitor.id)).map(monitor=>monitor.id));
const jobFiles=(await readdir(jobsDir)).filter(name=>/^cpmj_.+\.json$/i.test(name));
const pollutedJobs=[];
const orphanedFixtureMonitorIds=new Set();
for(const name of jobFiles){
  const file=path.join(jobsDir,name);
  const job=JSON.parse(await readFile(file,"utf8"));
  const directFixture=directFixtureMonitorIds.has(String(job.monitorId||""));
  const linkedFixture=pollutedMonitorIds.has(String(job.monitorId||""));
  const orphanedFixture=
    inPollutionWindow(job.createdAt)&&
    job.reason==="archive_created"&&
    !retainedMonitorIds.has(String(job.monitorId||""));
  if(orphanedFixture)orphanedFixtureMonitorIds.add(String(job.monitorId||""));
  if(inPollutionWindow(job.createdAt)&&(directFixture||linkedFixture||orphanedFixture))pollutedJobs.push({file,name,job});
}
const artifactMonitorIds=new Set([...pollutedMonitorIds,...orphanedFixtureMonitorIds]);
const artifactRoots=[
  "product-monitor-official-downloads",
  "product-monitor-reports",
  "product-monitor-official-exports",
];
const pollutedArtifacts=[];
for(const root of artifactRoots){
  for(const monitorId of artifactMonitorIds){
    const source=path.join(dataDir,root,monitorId);
    try{
      const sourceStat=await stat(source);
      if(!sourceStat.isDirectory())continue;
      const children=await readdir(source);
      pollutedArtifacts.push({root,monitorId,source,entryCount:children.length});
    }catch(error){
      if(error.code!=="ENOENT")throw error;
    }
  }
}

const summary={
  mode:apply?"apply":"dry-run",
  dataDir,
  criteria:{pollutionStart,pollutionEnd,archiveName:fixtureName,archiveImage:fixtureImage},
  monitorCount:pollutedMonitors.length,
  monitorIds:[...pollutedMonitorIds].sort(),
  jobCount:pollutedJobs.length,
  jobIds:pollutedJobs.map(item=>item.job.id).sort(),
  artifactCount:pollutedArtifacts.length,
  artifacts:pollutedArtifacts.map(item=>`${item.root}/${item.monitorId}`).sort(),
};

if(!apply){
  process.stdout.write(`${JSON.stringify(summary,null,2)}\n`);
  process.exit(0);
}

if(!pollutedMonitors.length&&!pollutedJobs.length){
  process.stdout.write(`${JSON.stringify(summary,null,2)}\n`);
  process.exit(0);
}

const quarantineDir=path.join(dataDir,"quarantine",`test-pollution-${new Date().toISOString().replace(/[:.]/g,"-")}`);
const quarantineJobsDir=path.join(quarantineDir,"codex-product-monitor-jobs");
await mkdir(quarantineJobsDir,{recursive:true});
await copyFile(monitorFile,path.join(quarantineDir,"product-monitors.before.json"));
await writeFile(
  path.join(quarantineDir,"product-monitors.quarantined.json"),
  `${JSON.stringify(pollutedMonitors,null,2)}\n`,
  "utf8",
);
const retainedMonitors=monitors.filter(monitor=>!pollutedMonitorIds.has(monitor.id));
const nextMonitorFile=`${monitorFile}.quarantine-${process.pid}.tmp`;
await writeFile(nextMonitorFile,`${JSON.stringify(retainedMonitors,null,2)}\n`,"utf8");
await rename(nextMonitorFile,monitorFile);
for(const item of pollutedJobs)await rename(item.file,path.join(quarantineJobsDir,item.name));
for(const item of pollutedArtifacts){
  const destinationRoot=path.join(quarantineDir,item.root);
  await mkdir(destinationRoot,{recursive:true});
  await rename(item.source,path.join(destinationRoot,item.monitorId));
}
await writeFile(path.join(quarantineDir,"manifest.json"),`${JSON.stringify({...summary,quarantineDir},null,2)}\n`,"utf8");
process.stdout.write(`${JSON.stringify({...summary,quarantineDir},null,2)}\n`);
