import { afterAll } from "bun:test";
import { rmSync } from "node:fs";
import { temporaryDirectories } from "./temporary-directories";

// Preloaded through bunfig.toml, so this hook runs once after the last test file.
// Registered from setup.ts it would run after the first file, under the files still
// sharing its database. Bun's test runner doesn't emit process "exit".
afterAll(() => {
	for (const directory of temporaryDirectories) {
		rmSync(directory, { recursive: true, force: true });
	}
});
