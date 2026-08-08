import { randomUUID } from "crypto";
import { renameSync, rmSync, writeFileSync } from "fs";

/**
 * Write a file atomically: write to a temp file in the same directory, then
 * rename it over the target. A crash mid-write leaves the original file intact.
 * When mode is given, the temp file is created with it so the renamed file
 * never has looser permissions.
 */
export function writeFileAtomicSync(path: string, content: string, mode?: number): void {
	const tempPath = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(tempPath, content, mode === undefined ? "utf-8" : { encoding: "utf-8", mode });
		renameSync(tempPath, path);
	} catch (error) {
		try {
			rmSync(tempPath, { force: true });
		} catch {
			// Ignore cleanup errors
		}
		throw error;
	}
}
