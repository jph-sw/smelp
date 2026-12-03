import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const iconPackage = "@hugeicons/core-free-icons";
const iconVersion: string = createRequire(import.meta.url)(
	`${iconPackage}/package.json`,
).version;
// Under /assets/, so the server answers a missing icon with a 404 and caches the rest
// for good. The version keeps that cache right across upgrades.
const iconDirectory = `assets/icons-${iconVersion}`;

async function loadIcons() {
	const icons: Record<string, unknown> = await import(iconPackage);
	return Object.entries(icons).filter(
		([name, icon]) => name.endsWith("Icon") && Array.isArray(icon),
	);
}

// A project icon is any name in the set, and the whole set is about 6 MB, so each
// icon is a file of its own.
function iconFiles(): Plugin {
	return {
		name: "icon-files",
		config: () => ({
			define: { __ICON_DIRECTORY__: JSON.stringify(iconDirectory) },
		}),
		async configureServer(server) {
			const icons = new Map(await loadIcons());
			const prefix = `/${iconDirectory}/`;
			server.middlewares.use((request, response, next) => {
				const url = request.url ?? "";
				if (!url.startsWith(prefix)) return next();
				const icon = icons.get(url.slice(prefix.length, -".json".length));
				response.statusCode = icon ? 200 : 404;
				response.setHeader("Content-Type", "application/json");
				response.end(JSON.stringify(icon ?? null));
			});
		},
		// Written directly, so the build log doesn't list thousands of files.
		async writeBundle({ dir = "dist" }) {
			const directory = path.join(dir, iconDirectory);
			await mkdir(directory, { recursive: true });
			await Promise.all(
				(await loadIcons()).map(([name, icon]) =>
					writeFile(path.join(directory, `${name}.json`), JSON.stringify(icon)),
				),
			);
		},
	};
}

export default defineConfig({
	plugins: [
		tanstackRouter({ target: "react", autoCodeSplitting: true }),
		react(),
		tailwindcss(),
		iconFiles(),
	],
	resolve: {
		alias: [{ find: "#", replacement: path.resolve(import.meta.dirname) }],
	},
	server: {
		proxy: {
			"/api": "http://localhost:3000",
			"/rpc": "http://localhost:3000",
			"/mcp": "http://localhost:3000",
			"/ics": "http://localhost:3000",
			"/.well-known/oauth-": "http://localhost:3000",
			"/oauth/register": "http://localhost:3000",
			"/oauth/token": "http://localhost:3000",
		},
	},
});
