import { describe, expect, it } from "vitest";
import {
	camerasOf,
	claimsOf,
	clocks,
	heardBy,
	laid,
	seatAt,
	stretches,
	within,
	wordsOf,
} from "../../tools/make-table.ts";

const grid = [
	{ x: 0, y: 0, width: 0.5, height: 0.5 },
	{ x: 0.5, y: 0, width: 0.5, height: 0.5 },
	{ x: 0, y: 0.5, width: 0.5, height: 0.5 },
	{ x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
];

describe("the transcript", () => {
	it("keeps words and leaves out punctuation, laughter and gaps", () => {
		const xml = `<nite:root>
   <w nite:id="a" starttime="1.0" endtime="1.5">It&#39;s</w>
   <w nite:id="b" starttime="1.5" endtime="1.5" punc="true">.</w>
   <vocalsound nite:id="c" starttime="2.0" endtime="3.0" type="laugh"/>
   <gap nite:id="d" starttime="3.0" endtime="4.0"/>
   <w nite:id="e" starttime="4.0" endtime="4.2" trunc="true">wo</w>
</nite:root>`;
		expect(wordsOf(xml)).toEqual([
			{ text: "It's", from: 1, to: 1.5 },
			{ text: "wo", from: 4, to: 4.2 },
		]);
	});

	it("reads which camera points at which speaker", () => {
		const xml = `<meeting observation="XX1a" duration="5">
  <speaker nite:id="XX1a_1" channel="0" nxt_agent="A" camera="Closeup2" role="PM"/>
  <speaker nite:id="XX1a_2" channel="1" nxt_agent="B" camera="Closeup1" role="ID"/>
</meeting>
<meeting observation="XX1b" duration="5">
  <speaker nite:id="XX1b_1" channel="0" nxt_agent="A" camera="Closeup4" role="PM"/>
</meeting>`;
		expect(camerasOf(xml, "XX1a")).toEqual({ A: 2, B: 1 });
		expect(() => camerasOf(xml, "nope")).toThrow();
	});

	it("joins one person's words less than 0.3 s apart and keeps overlaps apart", () => {
		const words = [
			{ from: 0, to: 1, seat: 1 },
			{ from: 1.2, to: 2, seat: 1 },
			{ from: 1.5, to: 1.8, seat: 2 },
			{ from: 2.3, to: 3, seat: 1 },
			{ from: 3.31, to: 4, seat: 1 },
		];
		expect(stretches(words)).toEqual([
			{ from: 0, to: 3, seat: 1 },
			{ from: 1.5, to: 1.8, seat: 2 },
			{ from: 3.31, to: 4, seat: 1 },
		]);
	});

	it("cuts spans to a window and counts from its start", () => {
		const spans = [
			{ from: 0, to: 5, seat: 1 },
			{ from: 8, to: 12, seat: 2 },
			{ from: 20, to: 25, seat: 3 },
			{ from: 10, to: 10, seat: 0 },
		];
		expect(within(spans, 4, 10)).toEqual([
			{ from: 0, to: 1, seat: 1 },
			{ from: 4, to: 6, seat: 2 },
		]);
	});
});

describe("what Fumetti heard", () => {
	const at = (id: number, x: number, y: number, formerly?: number[]) => ({
		id,
		face: { x: x - 0.05, y: y - 0.05, width: 0.1, height: 0.1 },
		...(formerly ? { formerly } : {}),
	});
	const events = [
		{ kind: "people", at: 1, people: [at(1, 0.2, 0.8), at(2, 0.8, 0.3)] },
		{ kind: "people", at: 2, people: [at(1, 0.2, 0.8), at(2, 0.8, 0.3), at(7, 0.25, 0.25, [5])] },
		{
			kind: "turn",
			at: 3,
			turn: { id: 1, person: 2, words: [{ text: "Hello", from: 1, to: 1.5 }] },
		},
		{
			kind: "turn",
			at: 4,
			turn: {
				id: 1,
				person: 2,
				words: [
					{ text: "Hello", from: 1, to: 1.5 },
					{ text: "there", from: 1.6, to: 2 },
				],
			},
		},
		{ kind: "turn", at: 5, turn: { id: 2, person: null, words: [{ text: "who", from: 3, to: 3.2 }] } },
		{ kind: "turn", at: 6, turn: { id: 3, person: 5, words: [{ text: "me", from: 4, to: 4.2 }] } },
		{ kind: "turn", at: 7, turn: { id: 4, person: 9, words: [{ text: "ghost", from: 5, to: 5.2 }] } },
	];

	it("finds the seat of a person by where their face was, and takes the last words of each turn", () => {
		expect(seatAt(grid, 0.8, 0.3)).toBe(1);
		const heard = heardBy(events, grid);
		expect(heard.map((w) => [w.text, w.seat])).toEqual([
			["Hello", 1],
			["there", 1],
			["who", null],
			["me", 0],
			["ghost", null],
		]);
	});

	it("puts words together into claims where one seat runs on", () => {
		const claims = claimsOf(heardBy(events, grid));
		expect(claims).toEqual([
			{ from: 1, to: 2, seat: 1 },
			{ from: 3, to: 3.2, seat: null },
			{ from: 4, to: 4.2, seat: 0 },
			{ from: 5, to: 5.2, seat: null },
		]);
	});
});

describe("the clocks", () => {
	const truth = ["a", "b", "c", "d", "e"].map((text, i) => ({ text, from: i, to: i + 0.5 }));

	it("finds how late one list is, whatever else is in it", () => {
		const heard = [
			...truth.map((w) => ({ text: w.text.toUpperCase(), from: w.from + 0.5, to: w.to + 0.5 })),
			{ text: "extra", from: 9, to: 9.5 },
		];
		const fit = clocks(truth, heard);
		expect(fit.matched).toBe(5);
		expect(fit.median).toBeCloseTo(0.5, 6);
		expect(fit.spread).toBeCloseTo(0, 6);
		expect(fit.endMedian).toBeCloseTo(0.5, 6);
	});
});

describe("the file", () => {
	it("is JSON that reads back as what was put in", () => {
		const meeting = {
			seconds: 3,
			seats: grid,
			truth: [{ from: 0, to: 1, seat: 1 }],
			fumetti: [{ from: 0, to: 1, seat: null }],
			words: [],
		};
		expect(JSON.parse(laid(meeting))).toEqual(meeting);
	});
});
