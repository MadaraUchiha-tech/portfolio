/**
 * Makes the moving pictures of the GitHub profile from the real page. The page's clock is stopped and moved on by hand,
 * one picture at a time, so the recording runs evenly however slow taking a picture is.
 *
 *   npm run dev                                       (in another window)
 *   node --experimental-strip-types tools/record.ts <folder> [name ...]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";

const PAGE = "http://localhost:5310/";
const PER_SECOND = 16;
const STEP = 1000 / PER_SECOND;
/** Where in the meeting the banner starts: a stretch in which the talk passes round the table. */
const FUMETTI_FROM = 22.4;

interface Take {
	width: number;
	height: number;
	seconds: number;
	quality: number;
	dark?: boolean;
	/** Seconds at the end that melt into the beginning, for pictures that never stand still. */
	melt?: number;
	/** Which second of the recording comes first in the file, so that a page that has just opened shows something. */
	start?: number;
	/** What to leave out or move so that the room becomes a banner. */
	css: string;
	room: string;
	/** Called once, before the first picture. */
	before?(page: Page, room: Locator): Promise<void>;
	/** Called before every picture. `t` is the time in seconds. */
	act(page: Page, room: Locator, t: number): Promise<void>;
}

/** Calls `then` in the one picture in which `t` passes `at`. */
const once = async (t: number, at: number, then: () => Promise<unknown>) => {
	if (t >= at && t < at + 1 / PER_SECOND - 1e-9) await then();
};

/** Moves the pointer along a line between two moments. */
async function sweep(
	page: Page,
	t: number,
	[from, to]: [number, number],
	a: [number, number],
	b: [number, number],
) {
	if (t < from || t > to) return;
	const part = (t - from) / (to - from);
	await page.mouse.move(a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part + Math.sin(part * 9) * 16, {
		steps: 3,
	});
}

const ONLY = (room: string) =>
	`.skip, body > :not(:has(${room}), ${room}), main > :not(${room}) { display: none !important }`;

const name = (dark: boolean): Take => ({
	width: 1280,
	height: 500,
	seconds: 6,
	melt: 0.75,
	quality: 62,
	dark,
	room: ".hero",
	css: `.map, .hero-foot, main, footer { display: none !important }
		.hero { min-height: 500px !important; padding: 0 !important; grid-template: 1fr / 1fr !important; place-items: center }
		.name { --size: 158px !important; line-height: 1.4 !important; display: flex; gap: 0.2em; align-self: center !important }`,
	async act(page, _room, t) {
		await sweep(page, t, [0.6, 1.5], [60, 330], [1230, 190]);
		await sweep(page, t, [2.6, 3.5], [1200, 330], [80, 210]);
	},
});

const TAKES: Record<string, Take> = {
	"name-light": name(false),
	"name-dark": name(true),
	fumetti: {
		width: 1280,
		height: 600,
		seconds: 9,
		quality: 66,
		room: "#fumetti",
		css: `${ONLY("#fumetti")}
			#fumetti { height: 600px; padding: 34px 40px !important; grid-template-columns: 430px 1fr !important }
			.table-words { align-self: start; margin-top: 150px }
			#fumetti > :is(.about, .links, .small), #fumetti :is(.actions, .lead, .strips, .table-result) { display: none !important }
			#fumetti h2 { font-size: 92px }
			.comic { width: 730px !important; margin: 0 !important }
			.comic::after { display: none !important }`,
		async before(page, room) {
			// Skips the round, asks for the captions and then turns the recording by hand, like the clock.
			await room.locator("[data-play]").evaluate((one: HTMLElement) => one.click());
			await room
				.locator("video")
				.evaluate((video: HTMLVideoElement) => video.dispatchEvent(new Event("ended")));
			await room.locator(".actions button.plain").evaluate((one: HTMLElement) => one.click());
			await page.waitForTimeout(400);
			await room.locator("video").evaluate((video: HTMLVideoElement) => video.pause());
		},
		async act(_page, room, t) {
			await room.locator("video").evaluate(
				(video: HTMLVideoElement, at) =>
					new Promise<void>((done) => {
						video.addEventListener("seeked", () => done(), { once: true });
						video.currentTime = at;
					}),
				FUMETTI_FROM + t,
			);
		},
	},
	bhttp: {
		width: 1280,
		height: 600,
		seconds: 8,
		quality: 74,
		room: "#bhttp",
		css: `${ONLY("#bhttp")}
			#bhttp { height: 600px; padding: 30px 44px !important; align-content: center }
			#bhttp > :is(.about, .links), #bhttp :is(.lead, .wire-said) { display: none !important }
			#bhttp h2 { font-size: 84px } .wire-answer { --size: 236px !important } .wire-play { margin: 0 !important }
			.wire-dial input:focus-visible { outline: none }`,
		async act(page, room, t) {
			const turn = (byte: number, from: number, to: number, a: number, b: number) =>
				t >= from && t <= to
					? page.evaluate(
							([byte, value]) => {
								const keys = document.querySelectorAll<HTMLButtonElement>(".byte");
								const dial = document.querySelector<HTMLInputElement>("#wire-dial");
								if (!keys[byte as number]?.classList.contains("is-chosen")) keys[byte as number]?.click();
								if (!dial) return;
								dial.value = String(value);
								dial.dispatchEvent(new Event("input"));
							},
							[byte, Math.round(a + ((b - a) * (t - from)) / (to - from))],
						)
					: undefined;
			const back = () => room.locator(".wire-said .plain").evaluate((one: HTMLElement) => one.click());
			await turn(18, 0.7, 1.7, 0x69, 0x7a);
			await once(t, 2.5, back);
			await turn(12, 2.6, 3.5, 0x45, 0xc0);
			await once(t, 4.3, back);
			await turn(1, 4.4, 5.4, 0x14, 0xe6);
			await once(t, 7, back);
			await once(t, 7.05, () =>
				page.evaluate(() => document.querySelectorAll<HTMLButtonElement>(".byte")[18]?.click()),
			);
		},
	},
	quanta: {
		width: 1280,
		height: 520,
		seconds: 6,
		melt: 0.75,
		quality: 40,
		room: "#quanta",
		css: `${ONLY("#quanta")}
			#quanta { min-height: 520px !important; height: 520px; padding: 34px 44px !important }
			#quanta :is(.lead, .universe-foot, .laws) { display: none !important }
			#quanta h2 { font-size: 92px }`,
		async act(page, _room, t) {
			if (t >= 1 && t <= 3.4) {
				const turn = (t - 1) * 2.6;
				await page.mouse.move(850 + 240 * Math.cos(turn), 300 + 150 * Math.sin(turn), { steps: 3 });
			}
		},
	},
	clawback: {
		width: 1280,
		height: 620,
		seconds: 6.5,
		quality: 80,
		room: "#clawback",
		css: `${ONLY("#clawback")}
			#clawback { height: 620px; padding: 0 44px !important; grid-template-columns: 430px 1fr !important }
			#clawback :is(.about, .links, .lead, .bill-said, .button) { display: none !important }
			#clawback h2 { font-size: 88px; max-width: none } .bill-sum { font-size: 60px } .bill-words { align-self: center }
			.bill-desk { translate: 0 44px }`,
		async act(_page, room, t) {
			const tap = (line: RegExp) =>
				room.getByRole("button", { name: line }).evaluate((one: HTMLElement) => one.click());
			await once(t, 1, () => tap(/^Olive/));
			await once(t, 1.8, () => tap(/^Fuel/));
			await once(t, 2.6, () => tap(/^Butter/));
			await once(t, 3.4, () => tap(/^Plum/));
		},
	},
	careslot: {
		width: 1280,
		height: 620,
		seconds: 9.5,
		start: 3,
		quality: 78,
		room: "#careslot",
		css: `${ONLY("#careslot")}
			#careslot { height: 620px; padding: 38px 44px !important }
			#careslot :is(.rush-foot, .lead), #careslot .button { display: none !important }
			#careslot h2 { font-size: 57px } #careslot .rush-said { font-size: 27px } .rush-track { font-size: 17px !important }`,
		async act(_page, room, t) {
			await once(t, 4.7, () => room.getByRole("switch").evaluate((one: HTMLElement) => one.click()));
		},
	},
	twokey: {
		width: 1280,
		height: 560,
		seconds: 6,
		quality: 80,
		room: "#twokey",
		css: `${ONLY("#twokey")}
			#twokey { height: 560px; padding: 26px 44px !important }
			#twokey :is(.about, .links, .keys-again), #twokey > .lead { display: none !important }
			#twokey h2 { font-size: 92px } .keys-play { --drop: 270px !important; margin-block: 0 !important }`,
		async act(page, _room, t) {
			await once(t, 0.9, () => page.keyboard.down("a"));
			await once(t, 2.3, () => page.keyboard.down("l"));
		},
	},
};

const [folder, ...names] = process.argv.slice(2);
if (!folder) throw new Error("Say where the pictures go: tools/record.ts <folder> [name ...]");
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({
	channel: "chrome",
	args: ["--use-angle=metal", "--enable-gpu", "--mute-audio"],
});

for (const [take, one] of Object.entries(TAKES).filter(([key]) => !names.length || names.includes(key))) {
	const page = await browser.newPage({
		viewport: { width: one.width, height: one.height },
		colorScheme: one.dark ? "dark" : "light",
	});
	await page.clock.install();
	await page.addInitScript((css) => {
		addEventListener("DOMContentLoaded", () => {
			const style = document.createElement("style");
			style.textContent = css;
			document.head.append(style);
		});
	}, one.css);
	await page.goto(PAGE);
	await page.waitForFunction(() => document.querySelector(".key"));
	await page.clock.pauseAt(Date.now() + 6000);
	// Long enough for the letters to grow and the waves to settle.
	if (one.melt) for (let i = 0; i < 12; i++) await page.clock.runFor(500);
	const room = page.locator(one.room);
	const frames = join(folder, `.${take}`);
	rmSync(frames, { recursive: true, force: true });
	mkdirSync(frames);
	await one.before?.(page, room);
	const melt = Math.round((one.melt ?? 0) * PER_SECOND);
	const count = Math.round(one.seconds * PER_SECOND);
	for (let i = 0; i < count + melt; i++) {
		await one.act(page, room, i / PER_SECOND);
		// Stylesheet animations do not follow the page's clock: move each of them on as well.
		await page.evaluate((step) => {
			for (const moving of document.getAnimations()) {
				moving.pause();
				moving.currentTime = Number(moving.currentTime ?? 0) + step;
				const end = moving.effect?.getComputedTiming().endTime ?? 0;
				if (Number(moving.currentTime) >= Number(end)) moving.finish();
			}
		}, STEP);
		await page.clock.runFor(STEP);
		await page.screenshot({ path: join(frames, `${String(i).padStart(4, "0")}.png`), animations: "allow" });
	}
	await page.close();
	const pictures = readdirSync(frames)
		.sort()
		.map((file) => join(frames, file));
	// The pictures after the end are laid over the first ones and fade out, so that the loop has no seam.
	for (let i = 0; i < melt; i++) {
		const [under, over] = [pictures[i], pictures[count + i]];
		if (!under || !over) continue;
		const mixed = join(frames, `mixed-${i}.png`);
		const part = ((i + 1) / (melt + 1)).toFixed(3);
		execFileSync("ffmpeg", [
			"-v",
			"error",
			"-y",
			"-i",
			under,
			"-i",
			over,
			"-filter_complex",
			`[0]format=gbrp[a];[1]format=gbrp[b];[a][b]blend=all_expr='A*${part}+B*(1-${part})'`,
			"-frames:v",
			"1",
			mixed,
		]);
		pictures[i] = mixed;
	}
	pictures.length = count;
	pictures.push(...pictures.splice(0, Math.round((one.start ?? 0) * PER_SECOND)));
	const out = join(folder, `${take}.webp`);
	execFileSync("img2webp", [
		"-loop",
		"0",
		"-min_size",
		"-d",
		String(Math.round(STEP)),
		"-lossy",
		"-q",
		String(one.quality),
		"-m",
		"4",
		...pictures,
		"-o",
		out,
	]);
	console.log(take, `${(statSync(out).size / 1e6).toFixed(2)} MB`);
}
await browser.close();
