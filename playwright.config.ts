import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "tests/e2e",
	timeout: 60_000,
	fullyParallel: true,
	workers: 3,
	forbidOnly: Boolean(process.env.CI),
	use: { baseURL: "http://localhost:5320", channel: "chrome", launchOptions: { args: ["--mute-audio"] } },
	webServer: { command: "npx vite preview --port 5320 --strictPort", port: 5320, reuseExistingServer: false },
});
