import { encodeRequest, explain, type Outcome, type Part, serve } from "../bhttp/protocol.ts";
import { find, make } from "../page.ts";

const REQUEST = encodeRequest({ method: "GET", path: "/index.html" });

/** Everything that one turned byte can make the server do (a test tries all 7,140), with the byte that gets you there. */
export const ENDINGS = {
	"200": { hint: "Put everything back as it was.", at: 0 },
	"404": { hint: "This is the path. Ask for a page that isn't there.", at: 18 },
	"405": { hint: "This is the method. Turn GET into something else.", at: 11 },
	"400": { hint: "This says how long the path is. Lie about it.", at: 16 },
	waits: { hint: "This says how many bytes follow. Promise more than you send.", at: 1 },
	silence: { hint: "This is the kind of message. Make up a new one.", at: 2 },
} as const;
export type Ending = keyof typeof ENDINGS;

export function ending(outcome: Outcome): string {
	const last = outcome.replies.at(-1);
	if (last) return String(last.status);
	return outcome.waiting ? "waits" : "silence";
}

const hex = (value: number) => value.toString(16).padStart(2, "0");
const letter = (value: number) => (value > 32 && value < 127 ? String.fromCharCode(value) : "");

export function startWire(room: HTMLElement): void {
	const play = find(room, ".wire-play");
	const bytes = REQUEST.slice();
	const seen = new Set<string>();
	let chosen = 18;
	let shown = "";

	const row = make("div", {
		class: "wire-bytes",
		role: "group",
		"aria-label": "The 28 bytes of the request",
	});
	const keys = [...bytes].map((_, i) => {
		const key = make("button", { type: "button", class: "byte" }, make("b"), make("small"));
		key.addEventListener("click", () => {
			chosen = i;
			show();
			dial.focus({ preventScroll: true });
		});
		return key;
	});

	const dial = make("input", { type: "range", min: "0", max: "255", step: "1", id: "wire-dial" });
	const label = make("label", { for: "wire-dial", class: "wire-label" });
	const answer = find(room, ".wire-answer");
	const why = make("p", { class: "wire-why" });
	/** The same words for screen readers, once the dial has come to rest. */
	const spoken = make("p", { class: "unseen", role: "status" });
	let resting = 0;
	const found = make("ul", { class: "wire-found", "aria-label": "What the server can do" });
	const count = make("p", { class: "wire-count" });
	const hint = make("button", { type: "button", class: "button", text: "Give me a hint" });
	const reset = make("button", { type: "button", class: "plain", text: "Put it back" });
	const chips = Object.keys(ENDINGS).map((name) => {
		const chip = make("li", { text: "?" });
		found.append(chip);
		return { name, chip };
	});
	play.append(
		spoken,
		row,
		make("div", { class: "wire-dial" }, label, dial),
		make("div", { class: "wire-said" }, why, found, count, make("div", { class: "actions" }, hint, reset)),
	);

	function group(parts: Part[]): void {
		row.replaceChildren(
			...parts.map((part) => {
				const box = make("div", {
					class: part.ok ? "wire-part" : "wire-part is-lost",
					style: `--n:${part.to - part.from}`,
				});
				box.append(...keys.slice(part.from, part.to));
				return box;
			}),
		);
	}

	function show(): void {
		const parts = explain(bytes);
		group(parts);
		keys.forEach((key, i) => {
			const value = bytes[i] ?? 0;
			const [code, sign] = key.children;
			if (code) code.textContent = hex(value);
			if (sign) sign.textContent = letter(value);
			key.classList.toggle("is-chosen", i === chosen);
			key.classList.toggle("is-changed", value !== REQUEST[i]);
			key.setAttribute("aria-pressed", String(i === chosen));
			key.setAttribute("aria-label", `Byte ${i + 1}: ${hex(value)} ${letter(value)}`.trim());
		});
		const part = parts.find((p) => chosen >= p.from && chosen < p.to);
		label.replaceChildren(
			make("b", { text: part?.name ?? "" }),
			make("span", { text: part ? part.meaning.replace(/^./, (c) => c.toUpperCase()) : "" }),
		);
		dial.value = String(bytes[chosen] ?? 0);
		dial.setAttribute(
			"aria-valuetext",
			`${hex(bytes[chosen] ?? 0)}, ${part?.name ?? ""}: ${part?.meaning ?? ""}`,
		);

		const outcome = serve(bytes);
		const now = ending(outcome);
		why.textContent = outcome.why;
		clearTimeout(resting);
		resting = window.setTimeout(() => {
			spoken.textContent = why.textContent;
		}, 500);
		if (now !== shown) {
			shown = now;
			answer.textContent = now;
			answer.classList.toggle("is-word", !/^\d+$/.test(now));
			answer.classList.remove("is-new");
			void answer.offsetWidth;
			answer.classList.add("is-new");
		}
		seen.add(now);
		const all = chips.length;
		const got = chips.filter(({ name, chip }) => {
			const has = seen.has(name);
			chip.textContent = has ? name : "?";
			chip.classList.toggle("is-seen", has);
			chip.classList.toggle("is-now", name === now);
			return has;
		}).length;
		count.textContent =
			got === all
				? "That's everything one byte can do to it. It's still running."
				: `${got} of ${all} answers found`;
		hint.hidden = got === all;
	}

	dial.addEventListener("input", () => {
		bytes[chosen] = Number(dial.value);
		show();
	});
	hint.addEventListener("click", () => {
		const next = chips.find(({ name }) => !seen.has(name));
		if (!next) return;
		const { at, hint: words } = ENDINGS[next.name as Ending];
		bytes.set(REQUEST);
		chosen = at;
		show();
		why.textContent = words;
		dial.focus({ preventScroll: true });
	});
	reset.addEventListener("click", () => {
		bytes.set(REQUEST);
		show();
	});
	show();
}
