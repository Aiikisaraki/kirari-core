import { request } from "../../api.js";
type Entry = { id: string; key: string; title: string; kind: string; version: string; sourceVersion: string | null; modified: boolean; enabled: boolean; requires: string[]; summary?: string };
type Library = { revision: string; rows: Entry[]; text?: string };
export async function resourceAction(input: Record<string, unknown>): Promise<Library> {
    return request("/api/extensions/resources", { method: "POST", body: JSON.stringify(input) });
}
