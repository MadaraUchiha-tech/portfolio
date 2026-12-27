import { describe, expect, it } from "vitest";
import { encodeRequest, serve } from "../../src/bhttp/protocol.ts";
import { excess, LINES } from "../../src/rooms/bill.ts";
import { race } from "../../src/rooms/race.ts";
import { balloon } from "../../src/rooms/table.ts";
import { describe as inWords, stability } from "../../src/rooms/universe.ts";
import { ENDINGS, ending } from "../../src/rooms/wire.ts";

/** A small generator with a seed, so that a failing case can be repeated. */
function seeded(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1664525 + 1013904223) % 4294967296;
		return state / 4294967296;
	};
}

describe("the invoice", () => {
	it("hides exactly £16.15 in exactly four lines", () => {
		const wrong = LINES.filter((line) => excess(line) > 0);
		expect(wrong.map((line) => line.name)).toEqual([
			"Plum tomatoes",
			"Olive oil, 5 litres",
			"Butter",
			"Fuel surcharge",
		]);
		expect(wrong.reduce((sum, line) => sum + excess(line), 0)).toBe(1615);
	});
	it("adds up to the goods total on the paper", () => {
		expect(LINES.reduce((sum, line) => sum + Math.round(line.quantity * line.charged * 100), 0)).toBe(63244);
	});
});

describe("the booking race", () => {
	it("lets one person through when they queue, whatever the order", () => {
		for (let seed = 1; seed <= 500; seed++) {
			const lanes = race(20, true, seeded(seed));
			expect(lanes.filter((lane) => lane.booked !== null)).toHaveLength(1);
			const turns = [...lanes].sort((a, b) => a.looks - b.looks);
			for (let i = 1; i < turns.length; i++)
				expect(turns[i]?.looks).toBeGreaterThanOrEqual(turns[i - 1]?.ends ?? 0);
		}
	});
	it("without the queue, books exactly those who looked before anybody had finished", () => {
		let double = 0;
		for (let seed = 1; seed <= 500; seed++) {
			const lanes = race(20, false, seeded(seed));
			const first = Math.min(...lanes.map((lane) => lane.booked ?? Number.POSITIVE_INFINITY));
			for (const lane of lanes)
				expect(lane.booked !== null).toBe(lane.looked < first || lane.booked === first);
			if (lanes.filter((lane) => lane.booked !== null).length > 1) double += 1;
		}
		expect(double).toBeGreaterThan(450);
	});
});

describe("the bytes", () => {
	const request = encodeRequest({ method: "GET", path: "/index.html" });
	it("is 28 bytes long, as the page says", () => expect(request).toHaveLength(28));
	it("can end in every way the page promises, and in no other", () => {
		const reached = new Set<string>([ending(serve(request))]);
		for (let i = 0; i < request.length; i++)
			for (let value = 0; value < 256; value++) {
				const turned = request.slice();
				turned[i] = value;
				reached.add(ending(serve(turned)));
			}
		expect([...reached].sort()).toEqual(Object.keys(ENDINGS).sort());
	});
	it("gives hints that lead there", () => {
		for (const [name, { at }] of Object.entries(ENDINGS)) {
			const reached = new Set<string>();
			for (let value = 0; value < 256; value++) {
				const turned = request.slice();
				turned[at] = value;
				reached.add(ending(serve(turned)));
			}
			expect(reached, name).toContain(name);
		}
	});
});

describe("the balloons", () => {
	const word = (text: string, from: number, seat: number | null) => ({ text, from, to: from + 0.3, seat });
	const words = [word("Hello", 1, 0), word("there.", 1.4, 0), word("Yes?", 2, 1), word("New", 5, 0)];
	it("shows a person their own words, up to now", () => {
		expect(balloon(words, 0, 1.2)).toBe("Hello");
		expect(balloon(words, 0, 2)).toBe("Hello there.");
		expect(balloon(words, 1, 2.1)).toBe("Yes?");
	});
	it("clears after a while and starts afresh after a pause", () => {
		expect(balloon(words, 0, 4)).toBe("");
		expect(balloon(words, 0, 5.1)).toBe("New");
	});
});

describe("the laws", () => {
	it("knows where plane waves stop being stable", () => {
		expect(stability(0, 2)).toBe(1);
		expect(stability(2, -1)).toBeLessThan(0);
	});
	it("has the right word for what was measured under real laws", () => {
		expect(inWords(0.0002, 0.053)).toMatch(/^Still/); // alpha 0, beta 0
		expect(inWords(0.0029, 0.086)).toMatch(/^Still/); // -0.5, -0.5
		expect(inWords(0.0025, 0.124)).toMatch(/^Calm/); // 1.5, -0.1
		expect(inWords(0.0414, 0.247)).toMatch(/^Restless/); // 0, 1.5
		expect(inWords(0.263, 0.537)).toMatch(/^Storm/); // 2, -1.5
	});
});
