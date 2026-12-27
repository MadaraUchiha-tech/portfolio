import { calm, find, make, whileShown } from "../page.ts";
import { type Lane, race } from "./race.ts";

// biome-ignore format: one line of names
const PEOPLE = ["Asha", "Bilal", "Chen", "Divya", "Elif", "Farid", "Gita", "Hugo", "Ines", "Jomo", "Kavya", "Lena", "Mateo", "Noor", "Oskar", "Priya", "Quinn", "Ravi", "Sofia", "Tariq"];

/** How long the race takes on the screen, whatever it takes in simulated time. */
const SECONDS = 2.6;

export function startRush(room: HTMLElement): void {
	const controls = find(room, ".rush-controls");
	const book = make("button", { class: "button", type: "button", text: "Book as all 20" });
	const lock = make("input", { type: "checkbox", role: "switch", id: "rush-lock" });
	const words = make("p", { class: "rush-said", "aria-live": "polite" });
	const track = make("div", { class: "rush-track", "aria-hidden": "true" });
	const rows = PEOPLE.map((name) => {
		const wait = make("i", { class: "wait" });
		const look = make("i", { class: "look" });
		const write = make("i", { class: "write" });
		const label = make("span", { text: name });
		track.append(make("div", { class: "rush-row" }, label, make("div", {}, wait, look, write)));
		return { label, wait, look, write };
	});
	controls.append(
		book,
		make(
			"label",
			{ class: "switch", for: "rush-lock" },
			lock,
			make("span", { text: "Make them wait in line" }),
		),
		words,
	);
	find(room, ".rush-play").append(track);

	let lanes: Lane[] = [];
	let length = 1;
	let at = 0;

	const span = (bar: HTMLElement, from: number, to: number) => {
		const [a, b] = [Math.min(from, at), Math.min(to, at)];
		bar.style.transform = `translateX(${(a / length) * 100}%) scaleX(${Math.max(0, (b - a) / length)})`;
	};
	const long = (bar: HTMLElement, from: number, to: number) => {
		bar.style.left = `${(from / length) * 100}%`;
		bar.style.width = `${((to - from) / length) * 100}%`;
	};

	function draw(): void {
		lanes.forEach((lane, i) => {
			const row = rows[i];
			if (!row) return;
			span(row.wait, lane.arrives, lane.looks);
			row.look.classList.toggle("is-there", at >= lane.looks);
			row.write.classList.toggle("is-there", at >= (lane.booked === null ? lane.looked : lane.booked));
		});
	}

	const loop = whileShown(track, (seconds) => {
		if (!lanes.length || at >= length) return false;
		at = calm() ? length : Math.min(length, at + (seconds / SECONDS) * length);
		draw();
		if (at < length) return true;
		const got = lanes.filter((lane) => lane.booked !== null).length;
		words.textContent =
			got === 1
				? "One patient has the appointment. The other 19 were told it is taken."
				: `${got} patients were told "it's yours", for the same time with the same doctor.`;
		words.classList.toggle("is-bad", got > 1);
		room.classList.toggle("is-fair", got === 1);
		book.removeAttribute("aria-disabled");
		return false;
	});

	function run(): void {
		// Without the lock a lucky order is possible. It is rare, and it would show nothing.
		do lanes = race(PEOPLE.length, lock.checked);
		while (!lock.checked && lanes.filter((lane) => lane.booked !== null).length < 2);
		// First come, first drawn. Who that is changes with every race.
		lanes.sort((a, b) => a.arrives - b.arrives);
		const names = PEOPLE.map((name) => ({ name, at: Math.random() })).sort((a, b) => a.at - b.at);
		rows.forEach((row, i) => {
			row.label.textContent = names[i]?.name ?? "";
		});
		length = Math.max(...lanes.map((lane) => lane.ends)) * 1.02;
		at = 0;
		lanes.forEach((lane, i) => {
			const row = rows[i];
			if (!row) return;
			long(row.look, lane.looks, lane.looked);
			row.look.classList.remove("is-there");
			row.write.className = `write ${lane.booked === null ? "is-refused" : "is-booked"}`;
			if (lane.booked === null) long(row.write, lane.looked, lane.looked);
			else long(row.write, lane.looked, lane.booked);
		});
		words.textContent = "";
		room.classList.remove("is-fair");
		// Not "disabled": that would throw the keyboard focus off the button.
		book.setAttribute("aria-disabled", "true");
		loop.wake();
		draw();
	}

	book.addEventListener("click", () => {
		if (!book.hasAttribute("aria-disabled")) run();
	});
	lock.addEventListener("change", run);

	// The first race runs by itself, so that the question is answered before anybody finds the button.
	const watch = new IntersectionObserver(
		([seen]) => {
			if (!seen?.isIntersecting) return;
			watch.disconnect();
			if (!lanes.length) run();
		},
		{ threshold: 0.6 },
	);
	watch.observe(track);
}
