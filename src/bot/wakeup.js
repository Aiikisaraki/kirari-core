"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.WakeupLedger = void 0;
exports.wakeupWindow = wakeupWindow;
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const day = 86400000;
const localDay = (at) => Math.floor((at + 8 * 3600000) / day);
// QQ documents "当天" without a timezone. Use China calendar days.
function wakeupWindow(at, now) {
    if (!Number.isFinite(at) || at <= 0 || now < at)
        return -1;
    const age = localDay(now) - localDay(at);
    return age === 0 ? 0 : age < 3 ? 1 : age < 7 ? 2 : age < 30 ? 3 : -1;
}
class WakeupLedger {
    dir;
    constructor(root, appId, owner) {
        if (!appId?.trim() || !owner?.trim())
            throw new Error("缺少召回身份");
        const key = (0, node_crypto_1.createHash)("sha256").update(JSON.stringify([appId.trim(), owner.trim()])).digest("hex");
        this.dir = path.join(root, "qq-wakeup", key);
    }
    anchor() {
        try {
            return Number(fs.readFileSync(path.join(this.dir, "interaction"), "utf8"));
        }
        catch {
            return 0;
        }
    }
    observe(at, now = Date.now()) {
        if (wakeupWindow(at, now) < 0 || at <= this.anchor())
            return;
        fs.mkdirSync(this.dir, { recursive: true });
        const tmp = path.join(this.dir, (0, node_crypto_1.randomUUID)());
        fs.writeFileSync(tmp, String(at), { mode: 0o600 });
        fs.renameSync(tmp, path.join(this.dir, "interaction"));
    }
    available(now = Date.now()) {
        const at = this.anchor();
        const window = wakeupWindow(at, now);
        if (window < 0)
            return;
        const file = path.join(this.dir, localDay(at) + "-" + window + ".used");
        if (!fs.existsSync(file))
            return { at, window, file };
    }
    claim(expected, now = Date.now()) {
        const slot = this.available(now);
        if (!slot || slot.at !== expected)
            return false;
        try {
            fs.writeFileSync(slot.file, String(now), { flag: "wx", mode: 0o600 });
            return true;
        }
        catch {
            return false;
        }
    }
}
exports.WakeupLedger = WakeupLedger;
