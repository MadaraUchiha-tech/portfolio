/**
 * Scoring for "Beat my model": a visitor (or Fumetti) says who speaks when, and the hand-made transcript says
 * who really did. Pure functions, no DOM, so the page and the tests use the same code.
 *
 * Times are seconds from the start of the clip. A seat is 0 to 3 in reading order (top left, top right,
 * bottom left, bottom right).
 */

/** A stretch of time. */
export interface Span {
	from: number;
	to: number;
}

/** Somebody says that `seat` speaks from `from` to `to`. A null seat means "I don't know" and claims nothing. */
export interface Claim extends Span {
	seat: number | null;
}

/** The transcript says that `seat` speaks from `from` to `to`. Different people may overlap in time. */
export interface Truth extends Span {
	seat: number;
}

/** A word as Fumetti heard it. */
export interface Heard extends Span {
	text: string;
	seat: number | null;
}

/** What `meeting.json` holds. */
export interface Meeting {
	/** Length of the clip. */
	seconds: number;
	/** Where the four close-ups are in the picture, as fractions of it, in reading order. */
	seats: { x: number; y: number; width: number; height: number }[];
	/** Who really speaks, by the transcript. */
	truth: Truth[];
	/** Whom Fumetti gave the words to in the end. */
	fumetti: Claim[];
	/** The words as Fumetti heard them. */
	words: Heard[];
}

export interface Score {
	/** Seconds in which the claimed seat is the one person who speaks. */
	right: number;
	/** Seconds in which somebody else was the one person who speaks. */
	wrong: number;
	/** Seconds in which one person speaks and nothing was claimed. */
	unsure: number;
	/** Seconds in which exactly one person speaks: right + wrong + unsure. */
	spoken: number;
}

/** Seconds are kept to a millionth, so that sums of 0.1 do not show up as 0.30000000000000004. */
const tidy = (seconds: number) => Math.round(seconds * 1e6) / 1e6;

/**
 * Measures `claims` against `truth` over the clip from 0 to `seconds`, and only while exactly ONE person speaks by
 * the transcript: a moment when several speak at once counts for nobody, and neither does silence.
 *
 * Where claims overlap, the one that began last holds, as a visitor who taps again has changed their mind. A claim
 * with a null seat claims nothing.
 *
 * `reaction` is for people, not for programs. Somebody who taps when they notice a new speaker is always a little
 * behind the voice, so every claim is taken to begin `reaction` seconds before it was made (0.7 s is about what a
 * person needs to hear who has started and move a finger). Only the beginnings move: a claim holds until it is
 * replaced, so a visitor's last tap still holds to the end of the clip. Fumetti's claims are measured with 0.
 */
export function score(claims: Claim[], truth: Truth[], seconds: number, reaction = 0.7): Score {
	const clip = (time: number) => Math.min(Math.max(time, 0), seconds);
	const held = claims
		.filter((claim): claim is Claim & { seat: number } => claim.seat !== null)
		.map((claim, order) => ({
			from: clip(claim.from - reaction),
			to: clip(claim.to),
			seat: claim.seat,
			order,
		}))
		.filter((claim) => claim.to > claim.from);
	const said = truth
		.map((span) => ({ ...span, from: clip(span.from), to: clip(span.to) }))
		.filter((span) => span.to > span.from);

	const edges = new Set<number>([0, seconds]);
	for (const span of [...held, ...said]) {
		edges.add(span.from);
		edges.add(span.to);
	}
	const times = [...edges].sort((a, b) => a - b);

	let right = 0;
	let wrong = 0;
	let unsure = 0;
	for (let i = 0; i + 1 < times.length; i++) {
		const from = times[i] as number;
		const to = times[i + 1] as number;
		const middle = (from + to) / 2;
		const speaking = new Set(
			said.filter((span) => span.from <= middle && middle < span.to).map((s) => s.seat),
		);
		if (speaking.size !== 1) continue;
		let claim: (typeof held)[number] | undefined;
		for (const candidate of held) {
			if (candidate.from > middle || middle >= candidate.to) continue;
			if (
				!claim ||
				candidate.from > claim.from ||
				(candidate.from === claim.from && candidate.order > claim.order)
			)
				claim = candidate;
		}
		if (!claim) unsure += to - from;
		else if (speaking.has(claim.seat)) right += to - from;
		else wrong += to - from;
	}
	return {
		right: tidy(right),
		wrong: tidy(wrong),
		unsure: tidy(unsure),
		spoken: tidy(right + wrong + unsure),
	};
}
