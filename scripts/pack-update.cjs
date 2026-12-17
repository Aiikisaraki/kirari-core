"use strict";
const fs = require("node:fs");
const path = require("node:path");

// Only replace packaged runtime entries. User data, models, settings and voices stay in place.
const entries = ["bin", "lib", "commands", "behavior", "resources", "node_modules",
    "voices.catalog.json", "package.json", "package-lock.json", "manifest.json"];
function updatePack(home, id, prepare) {
    if (!/^[a-z0-9][a-z0-9._-]+$/.test(id)) throw Error("无效扩展 ID");
    const dest = path.join(home, "extensions", id);
    const store = path.join(home, "extension-backups", id);
    fs.mkdirSync(store, { recursive: true });
    const lock = path.join(store, "updating");
    fs.mkdirSync(lock);
    const stage = path.join(lock, "stage");
    const previous = path.join(store, "previous");
    const old = path.join(lock, "old");
    let retain = false;
    try {
        fs.mkdirSync(stage);
        if (prepare) prepare(stage);
        else fs.cpSync(previous, stage, {recursive:true});
        const read = dir => JSON.parse(fs.readFileSync(path.join(dir,"manifest.json"),"utf8"));
        const manifest = read(stage);
        if (manifest.id !== id || manifest.apiVersion !== 1 || manifest.engine?.command !== "bin/server.cjs" ||
            !fs.statSync(path.join(stage,"bin","server.cjs")).isFile()) throw Error("扩展清单或入口不匹配");
        const installed = fs.existsSync(dest);
        if (installed && (fs.lstatSync(dest).isSymbolicLink() || read(dest).id !== id)) throw Error("目标目录与扩展不匹配");
        fs.mkdirSync(dest,{recursive:true});
        fs.mkdirSync(old);
        const moves = [];
        function move(from,to) {
            fs.renameSync(from,to);
            moves.push([from,to]);
        }
        try {
            for (const name of entries) {
                const file = path.join(dest,name);
                if (fs.existsSync(file)) move(file,path.join(old,name));
            }
            for (const name of entries) {
                const file = path.join(stage,name);
                if (fs.existsSync(file)) move(file,path.join(dest,name));
            }
            if (fs.existsSync(previous)) move(previous,path.join(lock,"retired"));
            if (installed) move(old,previous);
        } catch (error) {
            retain = true;
            for (const [from,to] of moves.reverse()) fs.renameSync(to,from);
            if (!installed) fs.rmdirSync(dest);
            retain = false;
            throw error;
        }
        return manifest.version;
    } finally {
        // Interrupted recovery must keep its only copy of the old runtime.
        if (!retain) fs.rmSync(lock,{recursive:true,force:true,maxRetries:3});
    }
}
module.exports = {updatePack, entries};
