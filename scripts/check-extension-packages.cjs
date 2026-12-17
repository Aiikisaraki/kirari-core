"use strict";
// Offline cross-repository acceptance. Run with a trusted extracted NSIS payload or voice source.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"kirari-package-"));
const home = path.join(tmp,"home");
const env = {...process.env, KIRARI_HOME:home};
const cli = (...args) => execFileSync(process.execPath,[path.join(__dirname,"ext-install.cjs"),...args],
    {env,encoding:"utf8",stdio:"pipe"});
const pack = (src,files,archive) => execFileSync("tar",["-czf",archive,...files],{cwd:src});
async function test() {
    const voice = path.resolve(process.argv[2] || path.join(__dirname,"../../kirari-ext-voice"));
    const bili = path.resolve(__dirname,"../../kirari-ext-bili");
    const grants = {};
    for (const [src,files] of [[voice,["voices.catalog.json","package-lock.json","node_modules"]],[bili,["commands","behavior","package-lock.json"]]]) {
        const archive = path.join(tmp,"pack.tar.gz");
        const runtime = ["manifest.json","package.json","bin","lib",...files].filter(f => fs.existsSync(path.join(src,f)));
        pack(src,runtime,archive);
        const manifest = JSON.parse(fs.readFileSync(path.join(src,"manifest.json")));
        const id = manifest.id;
        grants[id] = manifest.permissions;
        cli("install",archive);
        assert.ok(cli("status",id).includes(manifest.version));
        const dest = path.join(home,"extensions",id);
        if (fs.existsSync(path.join(src,"package-lock.json"))) assert.ok(fs.existsSync(path.join(dest,"package-lock.json")),"package-lock.json 应随包安装");
        const user = path.join(dest,src === voice ? "voices" : "data");
        fs.mkdirSync(user);
        fs.writeFileSync(path.join(user,"keep.txt"),"before");
        fs.writeFileSync(path.join(dest,"bin","legacy.txt"),"v1");
        cli("install",archive);
        assert.equal(fs.existsSync(path.join(dest,"bin","legacy.txt")),false);
        assert.equal(fs.readFileSync(path.join(user,"keep.txt"),"utf8"),"before");
        fs.writeFileSync(path.join(user,"keep.txt"),"after");
        cli("rollback",id);
        assert.equal(fs.readFileSync(path.join(dest,"bin","legacy.txt"),"utf8"),"v1");
        assert.equal(fs.readFileSync(path.join(user,"keep.txt"),"utf8"),"after");
        const bad = fs.mkdtempSync(path.join(tmp,"bad-"));
        fs.writeFileSync(path.join(bad,"manifest.json"),JSON.stringify({...manifest,apiVersion:999}));
        pack(bad,["manifest.json"],archive);
        assert.throws(()=>cli("install",archive),/API v999/);
        assert.ok(cli("status",id).includes(manifest.version));
        console.log("PASS install / upgrade / rollback / incompatible API",id);
    }
    const rootDir = path.join(home,"extensions");
    fs.writeFileSync(path.join(rootDir,"grants.json"),JSON.stringify(grants));
    process.env.KIRARI_HOME = home;
    const host = new (require("../src/extensions/host").ExtensionHost)({rootDir});
    try {
        assert.equal((await host.startAll()).length,2,host.startupIssues.join());
        assert.deepEqual((await host.getService("speech.tts").listVoices()).voices,[]);
        assert.equal((await host.getService("speech.stt").status()).ready,false);
        assert.equal((await host.getService("bili.explore").history()).seen,0);
        console.log("PASS packaged services");
    } finally { host.dispose(); }
}
test().finally(()=>fs.promises.rm(tmp,{recursive:true,force:true,maxRetries:5}))
    .catch(error=>{console.error(error);process.exitCode=1;});
