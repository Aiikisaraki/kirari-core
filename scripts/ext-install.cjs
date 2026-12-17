"use strict";
// Trusted, flat Kirari runtime archives only. Do not launch the sidecar before permission checks.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { parseManifest } = require("../src/extensions/protocol");
const { updatePack, entries } = require("./pack-update.cjs");
const home = path.resolve(process.env.KIRARI_HOME || process.env.PET_API_DATA_DIR || path.join(require("node:os").homedir(), ".kirari"));
const [action,arg] = process.argv.slice(2);

function install(file) {
    const archive = path.resolve(file);
    const tar = args => execFileSync("tar", args, {encoding:"utf8",maxBuffer:8*1024*1024});
    const names = tar(["-tzf",archive]).trimEnd().split(/\r?\n/);
    if (names.some(name => !entries.includes(name.split("/")[0]) ||
        name.includes("\\") || name.includes(":") || name.split("/").includes(".."))) throw Error("非运行时文件");
    // 符号链接只可能是 npm 在 node_modules/.bin 生成的快捷方式；暂存后统一移除，其它位置一律拒绝。
    if (tar(["-tvzf",archive]).trimEnd().split(/\r?\n/).some(line => !/^[-dl]/.test(line)))
        throw Error("安装包只允许普通文件、目录和依赖快捷方式");
    const manifest = parseManifest(JSON.parse(tar(["-xOzf",archive,"manifest.json"])));
    return updatePack(home, manifest.id, stage => {
        tar(["-xzf",archive,"-C",stage]);
        fs.rmSync(path.join(stage,"node_modules",".bin"),{recursive:true,force:true});
        (function walk(dir) {
            for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
                if (entry.isSymbolicLink()) throw Error("安装包含不允许的符号链接：" + path.relative(stage,path.join(dir,entry.name)));
                if (entry.isDirectory()) walk(path.join(dir,entry.name));
            }
        })(stage);
        const actual = parseManifest(JSON.parse(fs.readFileSync(path.join(stage,"manifest.json"),"utf8")));
        if (JSON.stringify(actual) !== JSON.stringify(manifest)) throw Error("清单不一致");
        if (actual.engine.launch === "host-node")
            execFileSync(process.execPath,["--check",path.join(stage,actual.engine.command)]);
        if (manifest.id === "com.akisaki.voice.aishell3") {
            for (const pkg of ["sherpa-onnx-node","sherpa-onnx-" + (process.platform === "win32" ? "win" : process.platform) + "-" + process.arch,
                "silk-wasm","@ffmpeg-installer/ffmpeg","@ffmpeg-installer/" + process.platform + "-" + process.arch])
                if (!fs.existsSync(path.join(stage,"node_modules",pkg,"package.json"))) throw Error("缺少依赖 " + pkg);
        }
    });
}
try {
    if (action === "install") console.log("已安装", install(arg));
    else if (action === "rollback") console.log("已回滚", updatePack(home,arg));
    else if (action === "status" && /^[a-z0-9][a-z0-9._-]+$/.test(arg)) {
        const pack = parseManifest(JSON.parse(fs.readFileSync(path.join(home,"extensions",arg,"manifest.json"),"utf8")));
        console.log(pack.id, pack.version);
    } else throw Error("用法：install <tar.gz> | rollback <id> | status <id>");
} catch (error) { console.error(error.message); process.exitCode = 1; }
