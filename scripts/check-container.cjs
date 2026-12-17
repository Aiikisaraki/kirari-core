"use strict";
// Exercise the release image without publishing a port or mounting an existing Kirari home.
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const {randomUUID} = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const image = process.argv[2];
if (!image) throw Error("Expected a local Core image tag");
const volume = "kirari-check-" + randomUUID();
const admin = randomUUID();
const docker = (...args) => execFileSync("docker",args,{encoding:"utf8",timeout:60000,
    cwd:path.resolve(__dirname,".."),env:{...process.env, ADMIN_PASSWORD:admin,BOT_TOKEN:randomUUID(),SESSION_SECRET:randomUUID()}}).trim();
const legacy = process.argv.includes("--legacy");
const file = legacy ? "docker-compose.yml" : "deploy/docker-compose.yml";
const spec = JSON.parse(docker("compose","-f",file,"config","--format","json")).services[legacy ? "pet-api" : "kirari-core"];
assert.ok(spec.environment.ADMIN_PASSWORD === admin);
const key = legacy ? "PET_API_DATA_DIR" : "KIRARI_HOME";
const home = spec.environment[key];
assert.equal(home,legacy ? "/data" : "/app/data");
assert.equal(spec.build.dockerfile, "deploy/Dockerfile");
assert.equal(spec.environment.STORAGE_TYPE,"db");
assert.ok(spec.volumes.some(v => v.type === "volume" && v.target === home));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"kirari-image-"));
const archive = path.join(tmp,"bili.tar.gz");
const pack = "com.akisaki.bili.explore";
let container;
const run = (...args) => docker("exec",container,...args);
function stop() { if (container) { docker("rm","-f",container); container = null; } }
function start(enabled = true) {
    container = docker("run","--pull=never","-d","--network","none","-v",volume+":"+home,
        "-e",key+"="+home,"-e","PORT=9089","-e","HOST=127.0.0.1","-e","STORAGE_TYPE="+spec.environment.STORAGE_TYPE,
        "-e","SESSION_SECRET","-e","BOT_TOKEN","-e",enabled ? "ADMIN_PASSWORD" : "ADMIN_PASSWORD=",image);
    try {
        console.log(run("node","-e",`
            const assert=require("node:assert/strict");
            (async()=>{
                const base="http://127.0.0.1:9089";
                let health;
                for(let i=0;i<60;i++){
                    try {health=await (await fetch(base+"/health")).json();break;}catch{}
                    await new Promise(r=>setTimeout(r,250));
                }
                assert.equal(health?.status,"ok");
                assert.equal(health.version,require("./package.json").version);
                for(const url of ["/","/console/"]){
                    const html=await (await fetch(base+url)).text();
                    const src=html.match(/src="([^"]+[.]js)"/)?.[1];
                    assert.ok(src);
                    assert.equal((await fetch(new URL(src,base+url))).status,200);
                }
                const endpoint=base+"/api/extensions/inventory";
                const pass=process.env.ADMIN_PASSWORD;
                assert.equal((await fetch(endpoint)).status,pass ? 401 : 503);
                if (pass) {
                    const response=await fetch(endpoint,{headers:{"X-Admin-Token":pass}});
                    assert.equal(response.status,200);
                    const {packs}=await response.json();
                    assert.ok(packs.some(p=>p.id==="com.akisaki.bili.explore" && !p.active && p.reasons.some(r=>r.includes("缺少授权"))));
                }
                require("kirari-net");
                console.log("PASS health, both console routes, access gate, net",health.version);
            })()
        `));
    } catch(error) { console.error(docker("logs","--tail","12",container)); throw error; }
}
try {
    execFileSync("tar",["-czf",archive,"manifest.json","package.json","lib","bin","commands","behavior"],
        {cwd:path.resolve(__dirname,"../../kirari-ext-bili")});
    docker("volume","create",volume);
    try {
        start(false);
        const db = 'const db=require("better-sqlite3")("' + home + '/database/pet_sessions.db",{fileMustExist:true});';
        run("node","-e",db+'db.exec("CREATE TABLE acceptance(n INTEGER);INSERT INTO acceptance VALUES(17)");db.close()');
        run("node","-e",`
            const sessions=require("./src/session/sessionManager");
            (async()=>{
                await sessions.initSession("session_acceptance");
                await sessions.saveMessage("session_acceptance","user","集成验收记录");
            })()
        `);
        docker("cp",archive,container+":/tmp/pack.tar.gz");
        // npm ci 产物：node_modules/.bin 快捷方式 + package-lock.json，安装器应接受并移除 .bin
        run("node","-e",`
            const fs=require("node:fs"),cp=require("node:child_process");
            fs.rmSync("/tmp/npm-like",{recursive:true,force:true});fs.mkdirSync("/tmp/npm-like");
            cp.execFileSync("tar",["-xzf","/tmp/pack.tar.gz","-C","/tmp/npm-like"]);
            fs.writeFileSync("/tmp/npm-like/package-lock.json","{}");
            fs.mkdirSync("/tmp/npm-like/node_modules/demo-pkg",{recursive:true});
            fs.writeFileSync("/tmp/npm-like/node_modules/demo-pkg/cli.js","");
            fs.mkdirSync("/tmp/npm-like/node_modules/.bin",{recursive:true});
            fs.symlinkSync("../demo-pkg/cli.js","/tmp/npm-like/node_modules/.bin/demo");
            fs.symlinkSync("/etc/passwd","/tmp/npm-like/lib/escape");
            const names = fs.readdirSync("/tmp/npm-like");
            cp.execFileSync("tar",["-czf","/tmp/escape.tar.gz","-C","/tmp/npm-like",...names]);
            fs.rmSync("/tmp/npm-like/lib/escape");
            cp.execFileSync("tar",["-czf","/tmp/npm-like.tar.gz","-C","/tmp/npm-like",...names]);
        `);
        assert.throws(()=>run("node","scripts/ext-install.cjs","install","/tmp/escape.tar.gz"),/符号链接/);
        run("node","scripts/ext-install.cjs","install","/tmp/npm-like.tar.gz");
        assert.ok(!run("sh","-c","test -e " + home + "/extensions/" + pack + "/node_modules/.bin && echo present || echo stripped").includes("present"));
        assert.ok(run("sh","-c","test -f " + home + "/extensions/" + pack + "/package-lock.json && echo kept").includes("kept"));
        console.log("PASS npm-ci style archive: .bin stripped, package-lock kept, escaping symlink rejected");
        for(let i=0;i<2;i++) run("node","scripts/ext-install.cjs","install","/tmp/pack.tar.gz");
        run("node","scripts/ext-install.cjs","rollback",pack);
        stop();
        start();
        assert.ok(run("node","scripts/ext-install.cjs","status",pack).includes(pack));
        run("node","-e",db+'require("node:assert/strict").equal(db.prepare("SELECT n FROM acceptance").pluck().get(),17);db.close()');
        run("node","-e",`
            const sessions=require("./src/session/sessionManager");
            sessions.getSessionMessages("session_acceptance").then(rows=>{
                require("node:assert/strict").equal(rows.filter(r=>r.content==="集成验收记录").length,1);
            })
        `);
        console.log("PASS container replacement, session history, SQLite persistence and extension rollback",home);
    } finally { stop(); docker("volume","rm",volume); }
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
