import { find, make } from "../page.ts";

interface Line {
	name: string;
	quantity: number;
	unit: string;
	charged: number;
	/** null = nobody agreed to this at all. */
	agreed: number | null;
	/** Where the line is in the picture: top left, top right, bottom right, bottom left. */
	box: [number, number, number, number, number, number, number, number];
}

const PICTURE = { width: 897, height: 705, left: 79, top: 95 };

/** The sample invoice of Clawback's demo. The boxes are where its reader found the lines. */
export const LINES: Line[] = [
	{
		name: "Plum tomatoes",
		quantity: 4,
		unit: "box",
		charged: 11.4,
		agreed: 10.95,
		box: [130, 302, 918, 302, 918, 332, 130, 330],
	},
	{
		name: "Olive oil, 5 litres",
		quantity: 3,
		unit: "each",
		charged: 38.95,
		agreed: 36.5,
		box: [131, 338, 920, 337, 920, 369, 131, 367],
	},
	{
		name: "Chicken breast",
		quantity: 6,
		unit: "case",
		charged: 31.2,
		agreed: 31.2,
		box: [130, 373, 920, 372, 920, 404, 130, 403],
	},
	{
		name: "Butter",
		quantity: 1,
		unit: "case",
		charged: 74,
		agreed: 71.5,
		box: [130, 409, 920, 409, 920, 439, 130, 438],
	},
	{
		name: "Salmon side",
		quantity: 7.385,
		unit: "kg",
		charged: 17.9,
		agreed: 17.9,
		box: [128, 444, 920, 446, 920, 475, 128, 475],
	},
	{
		name: "Flour",
		quantity: 2,
		unit: "sack",
		charged: 21.75,
		agreed: 21.75,
		box: [128, 481, 922, 480, 922, 513, 128, 510],
	},
	{
		name: "Napkins",
		quantity: 1,
		unit: "case",
		charged: 28.6,
		agreed: 28.6,
		box: [127, 514, 923, 517, 923, 549, 126, 545],
	},
	{
		name: "Fuel surcharge",
		quantity: 1,
		unit: "each",
		charged: 4.5,
		agreed: null,
		box: [127, 552, 923, 554, 923, 585, 127, 583],
	},
];

export const money = (pounds: number) => `£${pounds.toFixed(2)}`;

/** What the supplier took too much on this line, in whole pence. */
export function excess(line: Line): number {
	return Math.round((line.charged - (line.agreed ?? 0)) * line.quantity * 100);
}

export function startBill(room: HTMLElement): void {
	const desk = find(room, ".bill-desk");
	const result = find(room, ".bill-result");
	const wrong = LINES.filter((line) => excess(line) > 0);
	const found = new Set<Line>();
	/** The clock starts when the paper is on the screen. */
	let began = 0;

	const paper = make("div", { class: "bill-paper" });
	paper.append(
		make("img", {
			src: "/invoice/invoice.webp",
			width: String(PICTURE.width),
			height: String(PICTURE.height),
			alt: "Invoice HV-208841 from Harbour & Vale Provisions with eight lines, £639.06 in total",
			loading: "lazy",
		}),
	);
	const sum = make("output", { class: "bill-sum", text: money(0) });
	const said = make("p", { class: "bill-said", text: "Four lines are wrong." });
	const giveUp = make("button", { class: "button", type: "button", text: "Show me" });
	result.append(sum, said, giveUp);

	const watch = new IntersectionObserver(
		([seen]) => {
			if (!seen?.isIntersecting) return;
			watch.disconnect();
			began = performance.now();
		},
		{ threshold: 0.4 },
	);
	watch.observe(paper);

	const rows = new Map<Line, HTMLButtonElement>();
	for (const line of LINES) {
		const xs = [line.box[0], line.box[2], line.box[4], line.box[6]].map((x) => x - PICTURE.left);
		const ys = [line.box[1], line.box[3], line.box[5], line.box[7]].map((y) => y - PICTURE.top);
		const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
		const row = make("button", {
			class: "bill-row",
			type: "button",
			"aria-label": `${line.name}: ${line.quantity} at ${money(line.charged)}`,
			style: `left:${(left / PICTURE.width) * 100}%;width:${((right - left) / PICTURE.width) * 100}%;top:${((top - 3) / PICTURE.height) * 100}%;height:${((bottom - top + 6) / PICTURE.height) * 100}%`,
		});
		row.addEventListener("click", () => judge(line));
		rows.set(line, row);
		paper.append(row);
	}

	function mark(line: Line): void {
		const row = rows.get(line);
		if (!row || found.has(line)) return;
		found.add(line);
		row.classList.add("is-found");
		row.append(make("b", { text: `+${money(excess(line) / 100)}` }));
		row.disabled = true;
		sum.textContent = money([...found].reduce((total, one) => total + excess(one), 0) / 100);
	}

	function judge(line: Line): void {
		if (found.has(line)) return;
		if (excess(line) === 0) {
			said.textContent = `${line.name}: ${money(line.charged)}, exactly as agreed.`;
			const row = rows.get(line);
			row?.classList.remove("is-right");
			void row?.offsetWidth;
			row?.classList.add("is-right");
			return;
		}
		mark(line);
		const left = wrong.length - found.size;
		if (left > 0) {
			said.textContent =
				line.agreed === null
					? `Nobody agreed to a ${line.name.toLowerCase()}. ${left} to go.`
					: `${line.name}: ${money(line.agreed)} was agreed. ${left} to go.`;
			return;
		}
		const seconds = Math.round((performance.now() - began) / 1000);
		end(
			began && seconds < 600
				? `All of it, in ${seconds} seconds. Clawback reads a photo like this in three to six.`
				: "All of it. Clawback reads a photo like this in three to six seconds.",
		);
	}

	function end(words: string): void {
		said.textContent = words;
		giveUp.remove();
		for (const row of rows.values()) row.disabled = true;
		room.classList.add("is-solved");
	}

	giveUp.addEventListener("click", () => {
		for (const line of wrong) mark(line);
		end("These four. Clawback finds them in a photo in three to six seconds.");
	});

	const note = make("div", { class: "bill-note" }, make("h3", { text: "Agreed prices" }));
	const list = make("dl");
	for (const line of LINES.filter((l) => l.agreed !== null).sort((a, b) => a.name.localeCompare(b.name)))
		list.append(
			make("div", {}, make("dt", { text: line.name }), make("dd", { text: (line.agreed ?? 0).toFixed(2) })),
		);
	note.append(list);
	desk.append(paper, note);
}
