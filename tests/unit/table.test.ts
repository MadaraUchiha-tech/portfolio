import { describe, expect, it } from "vitest";
import meetingData from "../../src/table/meeting.json";
import { type Claim, type Meeting, score, type Truth } from "../../src/table/score.ts";

const meeting: Meeting = meetingData;

describe("score", () => {
	const truth: Truth[] = [
		{ from: 0, to: 4, seat: 1 },
		{ from: 6, to: 9, seat: 2 },
	];

	it("counts the seconds of a perfect claim as right", () => {
		const claims: Claim[] = [
			{ from: 0, to: 4, seat: 1 },
			{ from: 6, to: 9, seat: 2 },
		];
		expect(score(claims, truth, 10, 0)).toEqual({ right: 7, wrong: 0, unsure: 0, spoken: 7 });
	});

	it("counts everything as unsure when nothing is claimed, and a null seat claims nothing", () => {
		expect(score([], truth, 10, 0)).toEqual({ right: 0, wrong: 0, unsure: 7, spoken: 7 });
		expect(score([{ from: 0, to: 10, seat: null }], truth, 10, 0)).toEqual({
			right: 0,
			wrong: 0,
			unsure: 7,
			spoken: 7,
		});
	});

	it("counts another seat as wrong, and silence as nothing at all", () => {
		const claims: Claim[] = [{ from: 0, to: 10, seat: 2 }];
		expect(score(claims, truth, 10, 0)).toEqual({ right: 3, wrong: 4, unsure: 0, spoken: 7 });
	});

	it("measures only while exactly one person speaks", () => {
		const several: Truth[] = [
			{ from: 0, to: 4, seat: 1 },
			{ from: 2, to: 6, seat: 2 },
			{ from: 5, to: 7, seat: 3 },
		];
		const claims: Claim[] = [{ from: 0, to: 10, seat: 1 }];
		// Alone: seat 1 from 0 to 2, seat 2 from 4 to 5, seat 3 from 6 to 7.
		expect(score(claims, several, 10, 0)).toEqual({ right: 2, wrong: 2, unsure: 0, spoken: 4 });
	});

	it("does not count the same person twice when their own entries overlap", () => {
		const doubled: Truth[] = [
			{ from: 0, to: 3, seat: 1 },
			{ from: 2, to: 5, seat: 1 },
		];
		expect(score([], doubled, 10, 0).spoken).toBe(5);
	});

	it("lets the claim that began last hold", () => {
		const claims: Claim[] = [
			{ from: 0, to: 4, seat: 2 },
			{ from: 1, to: 3, seat: 1 },
		];
		expect(score(claims, [{ from: 0, to: 4, seat: 1 }], 4, 0)).toEqual({
			right: 2,
			wrong: 2,
			unsure: 0,
			spoken: 4,
		});
	});

	it("keeps to the clip", () => {
		const claims: Claim[] = [{ from: -5, to: 50, seat: 1 }];
		const long: Truth[] = [{ from: -3, to: 40, seat: 1 }];
		expect(score(claims, long, 10, 0)).toEqual({ right: 10, wrong: 0, unsure: 0, spoken: 10 });
	});

	it("moves claims earlier by the reaction time, 0.7 s unless told otherwise", () => {
		// Seat 1 speaks from 4.5 to 8. A visitor taps seat 1 at 5.0 and holds it to 8.0.
		const spoken: Truth[] = [{ from: 4.5, to: 8, seat: 1 }];
		const tap: Claim[] = [{ from: 5, to: 8, seat: 1 }];
		expect(score(tap, spoken, 10, 0)).toEqual({ right: 3, wrong: 0, unsure: 0.5, spoken: 3.5 });
		// 0.7 s earlier the tap holds from 4.3 to 8: all of 4.5 to 8 is right.
		expect(score(tap, spoken, 10)).toEqual({ right: 3.5, wrong: 0, unsure: 0, spoken: 3.5 });
		expect(score(tap, spoken, 10, 0.7)).toEqual(score(tap, spoken, 10));
	});

	it("gives a visitor who taps late and corrects the credit for the change, not for the old speaker", () => {
		const spoken: Truth[] = [
			{ from: 0, to: 5, seat: 0 },
			{ from: 5, to: 10, seat: 3 },
		];
		// Taps seat 0 at the start, then seat 3 at 5.6: with 0.7 s of grace the second begins at 4.9, which is
		// still inside seat 0's speech, so 0.1 s of it is wrong. The last tap holds to the end.
		const taps: Claim[] = [
			{ from: 0, to: 5.6, seat: 0 },
			{ from: 5.6, to: 10, seat: 3 },
		];
		const result = score(taps, spoken, 10);
		expect(result.right).toBeCloseTo(9.9, 6);
		expect(result.wrong).toBeCloseTo(0.1, 6);
		expect(result.unsure).toBeCloseTo(0, 6);
	});

	it("agrees with counting by the hundredth of a second", () => {
		let state = 12345;
		const next = () => {
			state = (state * 1103515245 + 12345) % 2147483648;
			return state / 2147483648;
		};
		const centi = () => Math.floor(next() * 4000);
		for (let round = 0; round < 40; round++) {
			const spans = (count: number) =>
				Array.from({ length: count }, () => {
					const a = centi();
					return { a, b: a + 1 + Math.floor(next() * 800), seat: Math.floor(next() * 4) };
				});
			const said = spans(8);
			const made = spans(6).map((span) => ({ ...span, seat: next() < 0.2 ? null : span.seat }));
			const reaction = next() < 0.5 ? 0 : 0.7;
			const total = 4000;
			let right = 0;
			let wrong = 0;
			let unsure = 0;
			for (let cell = 0; cell < total; cell++) {
				const speaking = new Set(
					said.filter((s) => s.a <= cell && cell < Math.min(s.b, total)).map((s) => s.seat),
				);
				if (speaking.size !== 1) continue;
				let held: { a: number; seat: number | null } | undefined;
				made.forEach((m) => {
					const shiftedFrom = Math.max(m.a - Math.round(reaction * 100), 0);
					const shiftedTo = Math.min(m.b, total);
					if (m.seat === null || cell < shiftedFrom || cell >= shiftedTo) return;
					if (!held || shiftedFrom >= held.a) held = { a: shiftedFrom, seat: m.seat };
				});
				if (!held) unsure++;
				else if (speaking.has(held.seat as number)) right++;
				else wrong++;
			}
			const result = score(
				made.map((m) => ({ from: m.a / 100, to: m.b / 100, seat: m.seat })),
				said.map((s) => ({ from: s.a / 100, to: s.b / 100, seat: s.seat })),
				total / 100,
				reaction,
			);
			expect(result.right).toBeCloseTo(right / 100, 5);
			expect(result.wrong).toBeCloseTo(wrong / 100, 5);
			expect(result.unsure).toBeCloseTo(unsure / 100, 5);
			expect(result.spoken).toBeCloseTo((right + wrong + unsure) / 100, 5);
		}
	});
});

describe("meeting.json", () => {
	it("has four seats in reading order inside the picture", () => {
		expect(meeting.seats).toHaveLength(4);
		meeting.seats.forEach((seat, index) => {
			expect(seat.x).toBeCloseTo((index % 2) * 0.5, 6);
			expect(seat.y).toBeCloseTo(Math.floor(index / 2) * 0.5, 6);
			expect(seat.x + seat.width).toBeLessThanOrEqual(1);
			expect(seat.y + seat.height).toBeLessThanOrEqual(1);
		});
	});

	it("keeps every time inside the clip and every seat one of the four", () => {
		for (const span of [...meeting.truth, ...meeting.fumetti, ...meeting.words]) {
			expect(span.from).toBeGreaterThanOrEqual(0);
			expect(span.to).toBeLessThanOrEqual(meeting.seconds);
			expect(span.to).toBeGreaterThan(span.from);
			if (span.seat !== null) expect([0, 1, 2, 3]).toContain(span.seat);
		}
		for (const span of meeting.truth) expect(span.seat).not.toBeNull();
	});

	it("has lists in time order, and a transcript with somebody speaking alone for a good part of it", () => {
		for (const list of [meeting.truth, meeting.fumetti, meeting.words])
			expect(list.map((s) => s.from)).toEqual([...list.map((s) => s.from)].sort((a, b) => a - b));
		const spoken = score([], meeting.truth, meeting.seconds, 0).spoken;
		expect(spoken).toBeGreaterThan(meeting.seconds / 4);
	});

	it("scores Fumetti's claims with every spoken second accounted for", () => {
		const result = score(meeting.fumetti, meeting.truth, meeting.seconds, 0);
		expect(result.right + result.wrong + result.unsure).toBeCloseTo(result.spoken, 6);
		expect(result.right).toBeGreaterThan(0);
	});
});
