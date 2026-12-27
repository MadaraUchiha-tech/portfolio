import "@fontsource-variable/schibsted-grotesk";
import "@fontsource-variable/martian-mono";
import "./styles/base.css";
import "./styles/hero.css";
import "./styles/others.css";
import "./rooms/table.css";
import "./rooms/wire.css";
import "./rooms/universe.css";
import "./rooms/bill.css";
import "./rooms/rush.css";
import "./rooms/keys.css";
import { startHero } from "./hero/hero.ts";

/** The rooms are built right after the name, before anybody gets there, so that nothing moves under a reader. */
const ROOMS: Record<string, () => Promise<(room: HTMLElement) => void>> = {
	fumetti: async () => (await import("./rooms/table.ts")).startTable,
	bhttp: async () => (await import("./rooms/wire.ts")).startWire,
	quanta: async () => (await import("./rooms/universe.ts")).startUniverse,
	clawback: async () => (await import("./rooms/bill.ts")).startBill,
	careslot: async () => (await import("./rooms/rush.ts")).startRush,
	twokey: async () => (await import("./rooms/keys.ts")).startKeys,
};

/** Once somebody has done something, the page no longer moves by itself: the jump would pull a button from under them. */
let touched = false;
for (const act of ["pointerdown", "keydown", "wheel", "touchstart"])
	addEventListener(act, () => (touched = true), { once: true, passive: true, capture: true });

const stage = document.querySelector<HTMLElement>(".hero");
const canvas = document.querySelector<HTMLCanvasElement>(".hero-canvas");
if (stage && canvas) {
	await Promise.all([document.fonts.load("100px Boldonse", "Navjeet Singh"), document.fonts.ready]);
	void startHero(stage, canvas, [...stage.querySelectorAll<HTMLElement>(".name span")]);
}

// All rooms are fetched first and then built in one go: while the page is still short, a room far below looks near.
const fetched = await Promise.allSettled(
	Object.entries(ROOMS).map(async ([id, load]) => ({ id, start: await load() })),
);
for (const one of fetched)
	try {
		if (one.status === "rejected") throw one.reason;
		const room = document.getElementById(one.value.id);
		if (room) one.value.start(room);
	} catch (reason) {
		// One broken room must not take the others with it.
		console.error(reason);
	}
// The last typefaces come with the rooms; only now does everything stand where it stays.
await document.fonts.ready;
if (location.hash && !touched) document.querySelector(location.hash)?.scrollIntoView();
document.documentElement.classList.add("is-built");
