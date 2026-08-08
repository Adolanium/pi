import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { PathLike } from "fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { migrateAuthToAuthJson } from "../src/migrations.ts";

const recorded = vi.hoisted(() => ({ writes: [] as string[], renames: [] as string[] }));

vi.mock("fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("fs")>();
	return {
		...actual,
		renameSync: (oldPath: PathLike, newPath: PathLike) => {
			recorded.renames.push(String(newPath));
			actual.renameSync(oldPath, newPath);
		},
	};
});

vi.mock("../src/utils/atomic-write.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/utils/atomic-write.ts")>();
	return {
		writeFileAtomicSync: (targetPath: string, content: string, mode?: number) => {
			recorded.writes.push(targetPath);
			actual.writeFileAtomicSync(targetPath, content, mode);
		},
	};
});

describe("auth.json migration", () => {
	const tempDirs: string[] = [];

	beforeEach(() => {
		recorded.writes.length = 0;
		recorded.renames.length = 0;
	});

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	function createAgentDir(): string {
		const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-auth-migration-test-"));
		tempDirs.push(agentDir);
		return agentDir;
	}

	function withAgentDir<T>(agentDir: string, fn: () => T): T {
		const previous = process.env[ENV_AGENT_DIR];
		process.env[ENV_AGENT_DIR] = agentDir;
		try {
			return fn();
		} finally {
			if (previous === undefined) {
				delete process.env[ENV_AGENT_DIR];
			} else {
				process.env[ENV_AGENT_DIR] = previous;
			}
		}
	}

	it("writes auth.json before rewriting settings.json and renaming oauth.json", () => {
		const agentDir = createAgentDir();
		fs.writeFileSync(
			path.join(agentDir, "oauth.json"),
			JSON.stringify({ anthropic: { access: "a", refresh: "r", expires: 1 } }),
		);
		fs.writeFileSync(
			path.join(agentDir, "settings.json"),
			JSON.stringify({ theme: "dark", apiKeys: { openai: "sk-test" } }),
		);

		const providers = withAgentDir(agentDir, () => migrateAuthToAuthJson());

		expect([...providers].sort()).toEqual(["anthropic", "openai"]);
		expect(JSON.parse(fs.readFileSync(path.join(agentDir, "auth.json"), "utf-8"))).toEqual({
			anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 },
			openai: { type: "api_key", key: "sk-test" },
		});
		expect(JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf-8"))).toEqual({ theme: "dark" });
		expect(fs.existsSync(path.join(agentDir, "oauth.json"))).toBe(false);
		expect(fs.existsSync(path.join(agentDir, "oauth.json.migrated"))).toBe(true);

		// A crash between steps must leave the credentials in auth.json already,
		// so the destructive steps (settings rewrite, oauth.json rename) come last.
		const authWrite = recorded.writes.findIndex((p) => p.endsWith("auth.json"));
		const settingsWrite = recorded.writes.findIndex((p) => p.endsWith("settings.json"));
		const oauthRename = recorded.renames.findIndex((p) => p.endsWith("oauth.json.migrated"));
		expect(authWrite).toBeGreaterThanOrEqual(0);
		expect(settingsWrite).toBeGreaterThan(authWrite);
		expect(oauthRename).toBeGreaterThan(settingsWrite);

		if (process.platform !== "win32") {
			expect(fs.statSync(path.join(agentDir, "auth.json")).mode & 0o777).toBe(0o600);
		}
		expect(fs.readdirSync(agentDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
	});

	it("skips the migration when auth.json already exists", () => {
		const agentDir = createAgentDir();
		fs.writeFileSync(path.join(agentDir, "auth.json"), JSON.stringify({ existing: { type: "api_key", key: "k" } }));
		fs.writeFileSync(path.join(agentDir, "oauth.json"), JSON.stringify({ anthropic: { access: "a" } }));

		const providers = withAgentDir(agentDir, () => migrateAuthToAuthJson());

		expect(providers).toEqual([]);
		expect(fs.existsSync(path.join(agentDir, "oauth.json"))).toBe(true);
		expect(fs.existsSync(path.join(agentDir, "oauth.json.migrated"))).toBe(false);
	});
});
