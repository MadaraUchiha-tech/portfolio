import { defineConfig } from "vitest/config";
import vercel from "./vercel.json" with { type: "json" };

// The preview, and with it every browser test, answers with the same security headers as the real site.
const everywhere = vercel.headers.find((rule) => rule.source === "/(.*)")?.headers ?? [];

export default defineConfig({
	// Nothing is put into the stylesheet as data: the security headers would refuse a font that comes that way.
	build: { target: "es2023", assetsInlineLimit: 0 },
	server: { port: 5310, strictPort: true },
	preview: { headers: Object.fromEntries(everywhere.map(({ key, value }) => [key, value])) },
	test: { include: ["tests/unit/**/*.test.ts"] },
});
