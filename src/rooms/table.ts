import { find, make, whileShown } from "../page.ts";
import data from "../table/meeting.json" with { type: "json" };
import { type Claim, type Heard, type Meeting, type Score, score } from "../table/score.ts";

const meeting = data as Meeting;
const SEATS = ["Top left", "Top right", "Bottom left", "Bottom right"];

type State = "ready" | "guessing" | "done" | "watching";

const percent = (part: number, whole: number) => Math.round((part / whole) * 100);

/** What is in the balloon of `seat` at time `now`: the words of its current stretch of talk, the last few of them. */
export function balloon(words: Heard[], seat: number | null, now: number): string {
	const heard = words.filter((word) => word.seat === seat && word.from <= now);
	const last = heard.at(-1);
	if (!last || now - last.to > 1.6) return "";
	let start = heard.length - 1;
	while (start > 0 && (heard[start]?.from ?? 0) - (heard[start - 1]?.to ?? 0) < 1.2) start -= 1;
	return heard
		.slice(Math.max(start, heard.length - 9))
		.map((word) => word.text)
		.join(" ");
}

export function startTable(room: HTMLElement): void {
	const comic = find(room, ".comic");
	const play = find<HTMLButtonElement>(room, "[data-play]");
	const actions = play.parentElement as HTMLElement;
	const result = find(room, ".table-result");
	const video = make("video", {
		src: "/table/meeting.mp4",
		playsinline: true,
		preload: "metadata",
		poster: "/table/meeting.webp",
	});
	const still = make("img", { src: "/table/meeting.webp", alt: "" });
	let state: State = "ready";
	let claims: Claim[] = [];
	let drawnAt = -1;

	const panels = meeting.seats.map((seat, i) => {
		const canvas = make("canvas", { width: "352", height: "288" });
		const speech = make("span", { class: "speech", hidden: true });
		const panel = make(
			"button",
			{
				class: "panel",
				type: "button",
				"aria-pressed": "false",
				"aria-label": `${SEATS[i]} is speaking`,
				"data-seat": String(i),
			},
			make("span", { class: "panel-cut" }, make("span", { class: "panel-tint" }, canvas)),
			speech,
		);
		panel.addEventListener("click", () => {
			if (state === "ready") start();
			else if (state === "guessing") say(i);
		});
		comic.append(panel);
		return { seat, canvas, panel, speech, pen: canvas.getContext("2d") };
	});
	const someone = make("p", { class: "someone", hidden: true });
	const strips = make("div", { class: "strips", hidden: true });
	video.className = "comic-source";
	comic.append(someone, strips, video);

	const now = () => Math.min(video.currentTime, meeting.seconds);
	const chosen = () => {
		const last = claims.at(-1);
		return last && last.to === Number.POSITIVE_INFINITY ? last.seat : null;
	};

	/** One face at a time: a new tap ends the one before, a second tap on the same face takes it back. */
	function say(seat: number): void {
		const before = chosen();
		const last = claims.at(-1);
		if (last && before !== null) last.to = now();
		if (before !== seat) claims.push({ from: now(), to: Number.POSITIVE_INFINITY, seat });
		mark();
	}

	function mark(): void {
		const seat = state === "guessing" ? chosen() : null;
		comic.classList.toggle("has-choice", seat !== null);
		panels.forEach(({ panel }, i) => {
			panel.setAttribute("aria-pressed", String(i === seat));
		});
	}

	function paint(from: CanvasImageSource, width: number, height: number): void {
		for (const { seat, canvas, pen } of panels)
			pen?.drawImage(
				from,
				seat.x * width,
				seat.y * height,
				seat.width * width,
				seat.height * height,
				0,
				0,
				canvas.width,
				canvas.height,
			);
	}

	const loop = whileShown(comic, () => {
		if (state === "ready" || state === "done") return false;
		if (video.currentTime !== drawnAt && video.readyState >= 2) {
			drawnAt = video.currentTime;
			paint(video, video.videoWidth, video.videoHeight);
		}
		comic.style.setProperty("--done", String(now() / meeting.seconds));
		if (state === "watching") {
			panels.forEach(({ speech }, i) => {
				const words = balloon(meeting.words, i, now());
				speech.hidden = !words;
				if (words) speech.textContent = words;
			});
			const lost = balloon(meeting.words, null, now());
			someone.hidden = !lost;
			someone.textContent = `Someone: ${lost}`;
		}
		return true;
	});

	async function begin(next: "guessing" | "watching"): Promise<void> {
		state = next;
		claims = [];
		video.currentTime = 0;
		comic.classList.add("is-on");
		mark();
		try {
			await video.play();
		} catch {
			// A browser that refuses sound still plays the picture; the lips are what the game is about.
			video.muted = true;
			try {
				await video.play();
			} catch {
				fail();
				return;
			}
		}
		loop.wake();
	}

	/** The recording didn't come. Nothing is lost by trying again. */
	function fail(): void {
		state = "ready";
		comic.classList.remove("is-on");
		mark();
		const retry = make("button", { class: "button", type: "button", text: "Try again" });
		retry.addEventListener("click", () => {
			video.load();
			start();
		});
		actions.replaceChildren(make("p", { class: "table-now", text: "The recording didn't load." }), retry);
	}

	function start(): void {
		result.replaceChildren();
		strips.hidden = true;
		actions.replaceChildren(make("p", { class: "table-now", text: "Tap whoever is speaking." }));
		void begin("guessing");
	}

	function strip(name: string, spans: Claim[]): HTMLElement {
		const bar = make("div", { class: "strip" });
		for (const { from, to, seat } of spans) {
			if (seat === null) continue;
			bar.append(
				make("i", {
					"data-seat": String(seat),
					style: `left:${(from / meeting.seconds) * 100}%;width:${((Math.min(to, meeting.seconds) - from) / meeting.seconds) * 100}%`,
				}),
			);
		}
		return make("div", { class: "strip-row" }, make("span", { text: name }), bar);
	}

	function sums(name: string, s: Score): HTMLElement {
		return make(
			"div",
			{ class: "sums" },
			make("h3", { text: name }),
			make("p", { class: "sums-right" }, make("b", { text: `${percent(s.right, s.spoken)}%` }), " right"),
			make("p", {
				class: "sums-wrong",
				text: `${percent(s.wrong, s.spoken)}% wrong name, ${percent(s.unsure, s.spoken)}% left open`,
			}),
		);
	}

	video.addEventListener("ended", () => {
		const before = state;
		state = "done";
		comic.classList.remove("is-on");
		for (const { speech } of panels) speech.hidden = true;
		someone.hidden = true;
		mark();
		if (before === "guessing") {
			const mine = claims.map((claim) => ({ ...claim, to: Math.min(claim.to, meeting.seconds) }));
			const you = score(mine, meeting.truth, meeting.seconds);
			const model = score(meeting.fumetti, meeting.truth, meeting.seconds, 0);
			result.replaceChildren(sums("You", you), sums("My model", model));
			strips.replaceChildren(
				strip("Truth", meeting.truth),
				strip("You", mine),
				strip("Model", meeting.fumetti),
			);
			strips.hidden = false;
		}
		const again = make("button", { class: "button", type: "button", text: "Play again" });
		const watch = make("button", { class: "plain", type: "button", text: "Watch with captions" });
		again.addEventListener("click", start);
		watch.addEventListener("click", () => {
			actions.replaceChildren(
				make("p", { class: "table-now", text: "These words, and who said them, are Fumetti's." }),
			);
			void begin("watching");
		});
		actions.replaceChildren(again, watch);
	});

	still.decode().then(
		() => paint(still, still.naturalWidth, still.naturalHeight),
		() => comic.classList.add("is-empty"),
	);
	play.addEventListener("click", start);
	addEventListener("keydown", (e) => {
		if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
		const seat = Number(e.key) - 1;
		if (state === "guessing" && loop.visible() && seat >= 0 && seat < panels.length) say(seat);
	});
	new IntersectionObserver(([seen]) => {
		if (!seen?.isIntersecting && !video.paused) video.pause();
		else if (seen?.isIntersecting && (state === "guessing" || state === "watching")) void video.play();
	}).observe(comic);
}
