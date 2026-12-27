/**
 * Makes the data of the game "Beat my model" (src/table, public/table) from its sources. Two steps, because
 * Fumetti has to listen to the meeting in between (that takes a few minutes at real speed):
 *
 *   1. node tools/make-table.ts clip   --window 566.5 --lead-in 90 --seconds 36
 *        makes .dev/ami/clip/<meeting>-<start>-<end>.webm: the four close-ups tiled 2 x 2 with the table
 *        microphone as sound, from `lead-in` seconds before the window to its end, and prints the command that
 *        runs Fumetti's own engine on it. The lead-in is there because the engine learns the voices as it goes.
 *   2. node tools/make-table.ts data   --window 566.5 --lead-in 90 --seconds 36 --events .dev/ami/run.jsonl
 *        makes public/table/meeting.mp4, public/table/meeting.webp and src/table/meeting.json.
 *
 * Both take --meeting (default ES2004a), --fumetti (the repository, default ~/projects/fumetti, read only),
 * --raw (the folder holding <meeting>/<meeting>.Closeup1.avi ... and .Array1-01.wav, default Fumetti's own
 * ml/data/ami/raw) and --annotations. Needs Node 22.18 or newer (it runs TypeScript as it is), ffmpeg, and
 * cwebp (`brew install webp`).
 *
 * Sources, read only. The AMI Meeting Corpus (University of Edinburgh and partners) is CC BY 4.0:
 *   - the close-up cameras and the table microphone Array1-01 of the meeting;
 *   - AMI's hand-made annotations: words with times per speaker, and which close-up camera points at which
 *     speaker (ml/data/ami/annotations);
 *   - what Fumetti itself heard and saw in the clip, as the JSON lines its recording runner writes.
 *
 * Makes:
 *   - public/table/meeting.mp4   the window, with sound, H.264 + AAC, at most 2 MB, cut from the raw cameras
 *   - public/table/meeting.webp  a still of it, at most 60 kB
 *   - src/table/meeting.json     seats, truth, what Fumetti said, and the words it heard (see score.ts)
 *
 * The window was chosen from the transcript and the camera pictures alone, never from what Fumetti did in it:
 * at least three people speak alone for 3 s or more, nobody for more than 45% of the time that anybody speaks
 * alone, several changes of speaker, everybody in their seat and in the picture, and a meeting whose cameras
 * Fumetti's own sync check found in step with the microphone (ml/sync). It is printed here, with that file's
 * word on each camera, so a different meeting can be checked the same way.
 *
 * Before anything is cut, the transcript's word times are compared with the times of the words Fumetti heard.
 * If the two clocks are more than 0.2 s apart (the median over words both have), the transcript is moved to
 * Fumetti's clock; otherwise it is left alone. Either way the figures are printed.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Claim, Heard, Meeting, Truth } from "../src/table/score.ts";

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** A word of the transcript, in seconds of the clip, by seat. */
export interface Said extends Truth {
	text: string;
}

/** Words of one person closer together than this (seconds) are one stretch of speaking. */
export const JOIN_GAP = 0.3;
/** The offset between the two clocks that is worth correcting (seconds). */
export const OFFSET_LIMIT = 0.2;

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	if (sorted.length === 0) return Number.NaN;
	return sorted.length % 2
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

function decode(text: string): string {
	return text
		.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

function attributes(tag: string): Record<string, string> {
	const found: Record<string, string> = {};
	for (const match of tag.matchAll(/([\w:]+)="([^"]*)"/g))
		found[match[1] as string] = decode(match[2] as string);
	return found;
}

/**
 * The words somebody said, from one `<meeting>.<agent>.words.xml`, in seconds of the meeting. Laughter, coughs,
 * gaps and punctuation are not words and are left out.
 */
export function wordsOf(xml: string): { text: string; from: number; to: number }[] {
	const found: { text: string; from: number; to: number }[] = [];
	for (const match of xml.matchAll(/<w\b([^>]*)>([^<]*)<\/w>/g)) {
		const at = attributes(match[1] as string);
		const text = decode(match[2] as string).trim();
		if (at.punc === "true" || !text || at.starttime === undefined || at.endtime === undefined) continue;
		const from = Number(at.starttime);
		const to = Number(at.endtime);
		if (Number.isFinite(from) && Number.isFinite(to) && to >= from) found.push({ text, from, to });
	}
	return found.sort((a, b) => a.from - b.from);
}

/** Which close-up camera (1 to 4) points at which speaker letter, from AMI's meetings.xml. */
export function camerasOf(xml: string, meeting: string): Record<string, number> {
	const block = new RegExp(`<meeting\\b[^>]*observation="${meeting}"[^>]*>([\\s\\S]*?)</meeting>`).exec(xml);
	if (!block) throw new Error(`${meeting} is not in meetings.xml.`);
	const cameras: Record<string, number> = {};
	for (const match of (block[1] as string).matchAll(/<speaker\b([^>]*)\/?>/g)) {
		const at = attributes(match[1] as string);
		const number = /Closeup(\d)/.exec(at.camera ?? "")?.[1];
		if (at.nxt_agent && number) cameras[at.nxt_agent] = Number(number);
	}
	return cameras;
}

/**
 * One stretch per person for words closer together than JOIN_GAP, kept apart from other people's, so that
 * overlapping speech stays as separate entries. Sorted by start.
 */
export function stretches<T extends { from: number; to: number; seat: number }>(
	words: T[],
): { from: number; to: number; seat: number }[] {
	const out: { from: number; to: number; seat: number }[] = [];
	const open = new Map<number, { from: number; to: number; seat: number }>();
	for (const word of [...words].sort((a, b) => a.from - b.from)) {
		const last = open.get(word.seat);
		if (last && word.from - last.to < JOIN_GAP) last.to = Math.max(last.to, word.to);
		else {
			const next = { from: word.from, to: word.to, seat: word.seat };
			open.set(word.seat, next);
			out.push(next);
		}
	}
	return out.sort((a, b) => a.from - b.from || a.seat - b.seat);
}

/** The part of some spans inside [from, to), as seconds from `from`. Spans that only touch the edge are dropped. */
export function within<T extends { from: number; to: number }>(spans: T[], from: number, to: number): T[] {
	return spans
		.filter((span) => span.to > from && span.from < to)
		.map((span) => ({
			...span,
			from: round(Math.max(span.from, from) - from),
			to: round(Math.min(span.to, to) - from),
		}));
}

/** The seat whose picture holds the point, or null. */
export function seatAt(seats: Box[], x: number, y: number): number | null {
	const found = seats.findIndex((s) => x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height);
	return found < 0 ? null : found;
}

/** The recorded events (see Fumetti's scene.ts), only as far as this tool reads them. */
interface Event {
	kind: string;
	at: number;
	people?: { id: number; face: Box | null; formerly?: number[] }[];
	turn?: { id: number; person: number | null; words: { text: string; from: number; to: number }[] };
}

/**
 * The words Fumetti ended with, each with the seat it gave them to, or null where it did not know. A person is put
 * at the seat where their face mostly was; somebody the engine first knew under another number counts as the one
 * it later took them for. Times are seconds of the clip.
 */
export function heardBy(events: Event[], seats: Box[]): Heard[] {
	const centres = new Map<number, { x: number[]; y: number[] }>();
	let latest: Event["people"] = [];
	for (const event of events) {
		if (event.kind !== "people" || !event.people) continue;
		latest = event.people;
		for (const person of event.people) {
			if (!person.face) continue;
			const at = centres.get(person.id) ?? { x: [], y: [] };
			at.x.push(person.face.x + person.face.width / 2);
			at.y.push(person.face.y + person.face.height / 2);
			centres.set(person.id, at);
		}
	}
	const seatOfPerson = new Map<number, number | null>();
	for (const [id, at] of centres) seatOfPerson.set(id, seatAt(seats, median(at.x), median(at.y)));
	for (const person of latest ?? [])
		for (const old of person.formerly ?? []) seatOfPerson.set(old, seatOfPerson.get(person.id) ?? null);

	const turns = new Map<number, NonNullable<Event["turn"]>>();
	for (const event of events) if (event.kind === "turn" && event.turn) turns.set(event.turn.id, event.turn);
	const words: Heard[] = [];
	for (const turn of turns.values()) {
		const seat = turn.person === null ? null : (seatOfPerson.get(turn.person) ?? null);
		for (const word of turn.words) words.push({ text: word.text, from: word.from, to: word.to, seat });
	}
	return words.sort((a, b) => a.from - b.from);
}

/** What Fumetti claimed: its words, put together where one seat (or one "don't know") runs on without a gap. */
export function claimsOf(words: Heard[]): Claim[] {
	const out: Claim[] = [];
	for (const word of [...words].sort((a, b) => a.from - b.from)) {
		const last = out[out.length - 1];
		if (last && last.seat === word.seat && word.from - last.to < JOIN_GAP)
			last.to = Math.max(last.to, word.to);
		else out.push({ from: word.from, to: word.to, seat: word.seat });
	}
	return out;
}

const normal = (text: string) => text.toLowerCase().replace(/[^a-z0-9']/g, "");

/**
 * How far the transcript's clock is from Fumetti's: the words that both have (the longest run of equal words, in
 * order) and the difference of their start times, Fumetti's minus the transcript's. Positive: Fumetti's are later.
 */
export function clocks(
	truth: { text: string; from: number; to: number }[],
	heard: { text: string; from: number; to: number }[],
) {
	const n = truth.length;
	const m = heard.length;
	const table = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--)
			(table[i] as number[])[j] =
				normal((truth[i] as { text: string }).text) === normal((heard[j] as { text: string }).text)
					? ((table[i + 1] as number[])[j + 1] as number) + 1
					: Math.max((table[i + 1] as number[])[j] as number, (table[i] as number[])[j + 1] as number);
	const starts: number[] = [];
	const ends: number[] = [];
	for (let i = 0, j = 0; i < n && j < m; ) {
		if (normal((truth[i] as { text: string }).text) === normal((heard[j] as { text: string }).text)) {
			starts.push((heard[j] as { from: number }).from - (truth[i] as { from: number }).from);
			ends.push((heard[j] as { to: number }).to - (truth[i] as { to: number }).to);
			i++;
			j++;
		} else if (((table[i + 1] as number[])[j] as number) >= ((table[i] as number[])[j + 1] as number)) i++;
		else j++;
	}
	const centre = median(starts);
	return {
		matched: starts.length,
		median: centre,
		/** A spread that ignores the odd wrong pair: the median distance from the median, scaled to a standard deviation. */
		spread: 1.4826 * median(starts.map((s) => Math.abs(s - centre))),
		endMedian: median(ends),
		within(limit: number) {
			return starts.filter((s) => Math.abs(s - centre) <= limit).length;
		},
	};
}

// ---- the run itself ------------------------------------------------------------------------------------------

function run(command: string, args: string[]): string {
	return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** ffmpeg's inputs for the four close-ups and the table microphone, from `start` for `seconds` of the meeting. */
function inputs(raw: string, meeting: string, start: number, seconds: number): string[] {
	const out: string[] = [];
	const files = [1, 2, 3, 4].map((n) => join(raw, meeting, `${meeting}.Closeup${n}.avi`));
	files.push(join(raw, meeting, `${meeting}.Array1-01.wav`));
	for (const file of files) {
		if (!existsSync(file)) throw new Error(`${file} does not exist.`);
		out.push("-ss", String(start), "-t", String(seconds), "-i", file);
	}
	return out;
}

/** Close-up n is the n-th tile in reading order (as in Fumetti's tools/sample_scene.py). */
const TILE = "[0:v][1:v][2:v][3:v]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[v]";

/** The clip Fumetti listens to: as its own tools make one, VP9 + Opus, 25 pictures a second. */
function clipOf(raw: string, meeting: string, start: number, seconds: number, out: string) {
	run("ffmpeg", [
		...["-v", "error", "-y", ...inputs(raw, meeting, start, seconds)],
		...["-filter_complex", TILE, "-map", "[v]", "-map", "4:a", "-r", "25"],
		...["-c:v", "libvpx-vp9", "-b:v", "1200k", "-deadline", "realtime", "-cpu-used", "8", "-threads", "2"],
		...["-c:a", "libopus", "-b:a", "96k", out],
	]);
}

/** Encodes the window from the raw cameras, with the best quality that still fits `limit` bytes. */
function cut(
	raw: string,
	meeting: string,
	start: number,
	seconds: number,
	out: string,
	limit: number,
): number {
	for (let crf = 19; crf <= 32; crf++) {
		run("ffmpeg", [
			...["-v", "error", "-y", ...inputs(raw, meeting, start, seconds)],
			...["-filter_complex", TILE, "-map", "[v]", "-map", "4:a", "-map_metadata", "-1", "-r", "25"],
			...["-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-pix_fmt", "yuv420p"],
			...["-crf", String(crf)],
			...["-c:a", "aac", "-b:a", "56k", "-ac", "1", "-ar", "48000"],
			...["-af", `afade=t=out:st=${Math.max(seconds - 0.4, 0)}:d=0.4`],
			...["-movflags", "+faststart", out],
		]);
		if (statSync(out).size <= limit) return crf;
	}
	throw new Error(`Even the lowest quality tried does not fit ${limit} bytes.`);
}

function still(video: string, at: number, out: string, limit: number): number {
	const png = `${out}.png`;
	run("ffmpeg", ["-v", "error", "-y", "-ss", String(at), "-i", video, "-frames:v", "1", png]);
	for (let quality = 98; quality >= 30; quality -= 4) {
		run("cwebp", ["-quiet", "-q", String(quality), "-m", "6", png, "-o", out]);
		if (statSync(out).size <= limit) break;
	}
	run("rm", ["-f", png]);
	if (statSync(out).size > limit) throw new Error(`The still does not fit ${limit} bytes.`);
	return statSync(out).size;
}

/** JSON the way `biome format` lays it out: tabs, one entry of a list per line, short objects on one line. */
export function laid(meeting: Meeting): string {
	const one = (value: unknown): string =>
		Array.isArray(value)
			? `[${value.map(one).join(", ")}]`
			: value && typeof value === "object"
				? `{ ${Object.entries(value)
						.map(([key, v]) => `${JSON.stringify(key)}: ${one(v)}`)
						.join(", ")} }`
				: JSON.stringify(value);
	const list = (entries: unknown[]) =>
		entries.length === 0 ? "[]" : `[\n${entries.map((entry) => `\t\t${one(entry)}`).join(",\n")}\n\t]`;
	return `{\n\t"seconds": ${meeting.seconds},\n\t"seats": ${list(meeting.seats)},\n\t"truth": ${list(meeting.truth)},\n\t"fumetti": ${list(meeting.fumetti)},\n\t"words": ${list(meeting.words)}\n}\n`;
}

/** The four close-ups, 2 x 2, as fractions of the picture. */
export const SEATS: Box[] = [
	{ x: 0, y: 0, width: 0.5, height: 0.5 },
	{ x: 0.5, y: 0, width: 0.5, height: 0.5 },
	{ x: 0, y: 0.5, width: 0.5, height: 0.5 },
	{ x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
];

function main() {
	const site = resolve(fileURLToPath(new URL("..", import.meta.url)));
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			fumetti: { type: "string", default: join(homedir(), "projects/fumetti") },
			raw: { type: "string" },
			annotations: { type: "string" },
			meeting: { type: "string", default: "ES2004a" },
			window: { type: "string", default: "566.5" },
			"lead-in": { type: "string", default: "90" },
			seconds: { type: "string", default: "36" },
			events: { type: "string" },
			still: { type: "string", default: "12" },
		},
	});
	const step = positionals[0];
	if (step !== "clip" && step !== "data")
		throw new Error(
			"Say which step: `clip` (makes what Fumetti listens to) or `data` (makes the site's files).",
		);
	const fumetti = resolve(values.fumetti as string);
	const raw = resolve(values.raw ?? join(fumetti, "ml/data/ami/raw"));
	const annotations = resolve(values.annotations ?? join(fumetti, "ml/data/ami/annotations"));
	const meeting = values.meeting as string;
	const window = Number(values.window);
	const leadIn = Number(values["lead-in"]);
	const seconds = Number(values.seconds);
	const stillAt = Number(values.still);
	if (
		![window, leadIn, seconds, stillAt].every(Number.isFinite) ||
		seconds <= 0 ||
		leadIn < 0 ||
		window < leadIn
	)
		throw new Error(
			"--window, --lead-in, --seconds and --still are seconds; the lead-in comes before the window.",
		);
	// The clip Fumetti hears begins `leadIn` seconds before the window; the window is [from, to) of the clip.
	const clipStart = round(window - leadIn);
	const from = leadIn;
	const to = round(leadIn + seconds);

	if (step === "clip") {
		const dir = join(site, ".dev/ami/clip");
		mkdirSync(dir, { recursive: true });
		const clip = join(dir, `${meeting}-${clipStart}-${round(window + seconds)}.webm`);
		clipOf(raw, meeting, clipStart, round(leadIn + seconds), clip);
		console.log(`${clip}\nFumetti listens to it with (in its web folder, one run, nothing tuned):`);
		console.log(
			`  node src/engine/run/run-recording.ts --video /dev-files/sample/<this file> --pace exact --out <events.jsonl>`,
		);
		console.log(
			"  (the file has to be reachable under Fumetti's ignored .dev/sample folder; a link is enough)",
		);
		return;
	}

	if (!values.events) throw new Error("--events is the JSON-lines file Fumetti's recording runner wrote.");
	const annotationsXml = join(annotations, "corpusResources/meetings.xml");
	for (const file of [values.events, annotationsXml])
		if (!existsSync(file)) throw new Error(`${file} does not exist.`);
	const seats = SEATS;

	// Fumetti's own check of whether each camera's picture runs in step with the microphone.
	const syncFile = join(fumetti, `ml/sync/${meeting}.json`);
	if (existsSync(syncFile)) {
		const sync = JSON.parse(readFileSync(syncFile, "utf8")) as {
			cameras: Record<string, { usable: boolean; short_by: number; segments: { offset_frames: number }[] }>;
		};
		for (const [camera, found] of Object.entries(sync.cameras))
			console.log(
				`Sync ${camera}: ${found.usable ? "usable" : "NOT usable"}, offsets ${[...new Set(found.segments.map((x) => x.offset_frames))].join("/")} frames, ${found.short_by} frames missing.`,
			);
	} else
		console.log(`No sync file for ${meeting}: whether the pictures run in step with the sound is not known.`);

	// Who sits in which tile: Closeup1, 2 on the top row and 3, 4 on the bottom row, which is the reading order.
	const cameras = camerasOf(readFileSync(annotationsXml, "utf8"), meeting);
	const seatOf: Record<string, number> = {};
	for (const [agent, camera] of Object.entries(cameras)) seatOf[agent] = camera - 1;

	const words: (Said & { agent: string })[] = [];
	for (const agent of Object.keys(seatOf))
		for (const word of wordsOf(
			readFileSync(join(annotations, `words/${meeting}.${agent}.words.xml`), "utf8"),
		))
			words.push({ agent, text: word.text, from: word.from, to: word.to, seat: seatOf[agent] as number });
	words.sort((a, b) => a.from - b.from);

	const events = readFileSync(values.events, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Event);
	const heard = heardBy(events, seats);

	// The two clocks. Words of the transcript from a second before the clip to its end.
	const length = to + 2;
	const shifted = (start: number) => words.map((w) => ({ ...w, from: w.from - start, to: w.to - start }));
	const near = (start: number) => shifted(start).filter((w) => w.from > -1 && w.to < length + 1);
	let start = clipStart;
	let fit = clocks(near(start), heard);
	console.log(
		`Clocks: ${fit.matched} of ${heard.length} heard words are in the transcript too. Fumetti's start times minus the transcript's: median ${fit.median.toFixed(3)} s, spread ${fit.spread.toFixed(3)} s, ${fit.within(0.2)} of ${fit.matched} within 0.2 s of the median.`,
	);
	if (Math.abs(fit.median) > OFFSET_LIMIT) {
		start -= fit.median;
		fit = clocks(near(start), heard);
		console.log(
			`More than ${OFFSET_LIMIT} s apart: the transcript is moved by ${(-fit.median).toFixed(3)} s.`,
		);
	} else console.log(`Within ${OFFSET_LIMIT} s: the transcript is left where it is.`);

	// The window, in seconds from its own start.
	const clipped = within(shifted(start), from, to);
	const truth = stretches(clipped).map((s) => ({ from: round(s.from), to: round(s.to), seat: s.seat }));
	const heardIn = within(heard, from, to);
	const fumettiClaims = claimsOf(heardIn).map((c) => ({
		from: round(c.from),
		to: round(c.to),
		seat: c.seat,
	}));

	const result: Meeting = { seconds, seats, truth, fumetti: fumettiClaims, words: heardIn };
	mkdirSync(join(site, "public/table"), { recursive: true });
	mkdirSync(join(site, "src/table"), { recursive: true });
	const mp4 = join(site, "public/table/meeting.mp4");
	const crf = cut(raw, meeting, window, seconds, mp4, 2_000_000 - 50_000);
	const webp = join(site, "public/table/meeting.webp");
	const stillBytes = still(mp4, stillAt, webp, 60_000 - 2_000);
	writeFileSync(join(site, "src/table/meeting.json"), laid(result));
	console.log(
		`meeting.mp4 ${(statSync(mp4).size / 1e6).toFixed(2)} MB (crf ${crf}), meeting.webp ${(stillBytes / 1e3).toFixed(1)} kB, ${truth.length} truth entries, ${fumettiClaims.length} claims, ${heardIn.length} words.`,
	);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
