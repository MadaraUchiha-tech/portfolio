import { find, make } from "../page.ts";

/** A yes counts for this long after letting go, so that one mouse can play both people. */
const HOLDS_MS = 2500;

interface Person {
	name: string;
	key: string;
}
const PEOPLE: [Person, Person] = [
	{ name: "Asha", key: "a" },
	{ name: "Bilal", key: "l" },
];

export function startKeys(room: HTMLElement): void {
	const play = find(room, ".keys-play");
	const said = make("p", { class: "keys-said", "aria-live": "polite", text: "The money hasn't moved." });
	const liquid = make("div", { class: "keys-liquid", "aria-hidden": "true" });
	const again = make("button", {
		class: "plain keys-again",
		type: "button",
		text: "Ask again",
		hidden: true,
	});
	const people = PEOPLE.map((person) => {
		liquid.append(make("i"));
		const button = make(
			"button",
			{ class: "key", type: "button", "aria-keyshortcuts": person.key, "aria-pressed": "false" },
			make("b", { text: person.key.toUpperCase() }),
			make("span", { text: person.name }),
		);
		return { ...person, button, held: false, until: 0 };
	});
	const sum = make("p", { class: "keys-sum", text: "£420" });
	play.append(liquid, ...people.map((p) => p.button), sum, said, again);

	// Drops flow into each other: blur them, then keep only what is dense enough.
	document.body.insertAdjacentHTML(
		"beforeend",
		`<svg width="0" height="0" aria-hidden="true" style="position:absolute"><filter id="flow" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="22" result="soft"/><feColorMatrix in="soft" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 26 -11" result="drops"/><feSpecularLighting in="drops" surfaceScale="0" lighting-color="#fff" result="none"><feDistantLight azimuth="235" elevation="50"/></feSpecularLighting><feGaussianBlur in="drops" stdDeviation="9" result="height"/><feSpecularLighting in="height" surfaceScale="9" specularConstant="1.05" specularExponent="34" lighting-color="#fff" result="shine"><feDistantLight azimuth="250" elevation="52"/></feSpecularLighting><feComposite in="shine" in2="drops" operator="in" result="gloss"/><feMerge><feMergeNode in="drops"/><feMergeNode in="gloss"/></feMerge></filter></svg>`,
	);

	let paid = false;

	function show(): void {
		const yes = people.map((p) => p.held || p.until > performance.now());
		people.forEach((p, i) => {
			play.style.setProperty(`--yes-${i}`, yes[i] ? "1" : "0");
			p.button.setAttribute("aria-pressed", String(yes[i]));
		});
		if (paid) return;
		const [first, second] = people;
		if (yes[0] && yes[1]) {
			paid = true;
			play.classList.add("is-paid");
			said.textContent = "Paid. Two people said yes to exactly this refund.";
			again.hidden = false;
			const held = people.some((p) => p.button === document.activeElement);
			for (const p of people) p.button.disabled = true;
			if (held) again.focus({ preventScroll: true });
		} else if (yes[0]) said.textContent = `${first?.name} said yes. Now it needs ${second?.name}.`;
		else if (yes[1]) said.textContent = `${second?.name} said yes. Now it needs ${first?.name}.`;
		else said.textContent = "The money hasn't moved.";
	}

	function press(i: number, down: boolean): void {
		const person = people[i];
		if (!person || paid || person.held === down) return;
		person.held = down;
		if (!down) {
			person.until = performance.now() + HOLDS_MS;
			setTimeout(show, HOLDS_MS + 20);
		}
		show();
	}

	people.forEach((person, i) => {
		person.button.addEventListener("pointerdown", (e) => {
			person.button.setPointerCapture(e.pointerId);
			press(i, true);
		});
		for (const end of ["pointerup", "pointercancel", "blur"] as const)
			person.button.addEventListener(end, () => press(i, false));
		person.button.addEventListener("contextmenu", (e) => e.preventDefault());
		// Enter, space and assistive technology arrive as a click without a pointer.
		person.button.addEventListener("click", (e) => {
			if (e.detail !== 0) return;
			press(i, true);
			press(i, false);
		});
	});

	let visible = false;
	new IntersectionObserver(([seen]) => {
		visible = seen?.isIntersecting ?? false;
	}).observe(play);
	const whose = (e: KeyboardEvent) => people.findIndex((p) => p.key === e.key.toLowerCase());
	addEventListener("keydown", (e) => {
		if (!visible || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return;
		press(whose(e), true);
	});
	// Letting go always counts, wherever the page has been scrolled to: nobody may hold a key they have left.
	addEventListener("keyup", (e) => press(whose(e), false));
	addEventListener("blur", () => {
		for (const i of people.keys()) press(i, false);
	});

	again.addEventListener("click", () => {
		paid = false;
		play.classList.remove("is-paid");
		again.hidden = true;
		for (const p of people) {
			p.button.disabled = false;
			p.held = false;
			p.until = 0;
		}
		show();
		people[0]?.button.focus({ preventScroll: true });
	});
}
