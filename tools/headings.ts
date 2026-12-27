/**
 * Draws the headings of the GitHub profile, where neither typefaces nor colours can be chosen: once for the light
 * page and once for the dark one, on a transparent ground.
 *
 *   node --experimental-strip-types tools/headings.ts <folder>
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

/** File, big words, the line under them, colour on the light page, colour on the dark page. */
const HEADINGS = [
	["fumetti", "Fumetti", "puts words beside faces", "#b27500", "#ffcb2e"],
	["bhttp", "bhttp", "is HTTP in binary, from the spec up", "#2342e0", "#8197ff"],
	["quanta", "Quanta", "rewrites its own laws of physics", "#7a2fd0", "#c79bff"],
	["clawback", "Clawback", "gets back what suppliers overcharge", "#d12f66", "#ffb0c6"],
	["doublebook", "doublebook", "finds the bug that 21 tests missed", "#d8430f", "#ff7a4d"],
	["careslot", "CareSlot", "never books one doctor twice", "#d8430f", "#ff7a4d"],
	["twokey", "Twokey", "makes AI agents ask first", "#0c7a5e", "#5fdcb2"],
	["bugs", "Bugs I found", "in other people's code", "#0e2b27", "#dfe8e0"],
] as const;

const folder = process.argv[2];
if (!folder) throw new Error("Say where the pictures go: tools/headings.ts <folder>");
mkdirSync(folder, { recursive: true });
const [loud, plain] = [
	"public/fonts/boldonse.woff2",
	"node_modules/@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2",
].map((file) => `url(data:font/woff2;base64,${readFileSync(file).toString("base64")})`);

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1280, height: 400 } });
for (const [file, name, line, light, dark] of HEADINGS)
	for (const [theme, colour, ink] of [
		["light", light, "#1f2328"],
		["dark", dark, "#f0f6fc"],
	]) {
		await page.setContent(`<style>
			@font-face { font-family: Loud; src: ${loud} }
			@font-face { font-family: Plain; src: ${plain}; font-weight: 400 900 }
			body { margin: 0; background: none }
			div { width: 1280px; padding: 22px 0 6px; box-sizing: border-box }
			b { display: block; font: 400 104px/1.72 Loud; color: ${colour}; margin-left: -4px }
			span { display: block; font: 650 50px/1.25 Plain; color: ${ink} }
		</style><div><b>${name}</b><span>${line}</span></div>`);
		await page.evaluate(() => document.fonts.ready);
		const png = join(folder, `${file}.png`);
		await page.locator("div").screenshot({ path: png, omitBackground: true });
		execFileSync("cwebp", ["-quiet", "-lossless", png, "-o", join(folder, `heading-${file}-${theme}.webp`)]);
		rmSync(png);
	}
await browser.close();
