/** Small helpers for the rooms: making elements, drawing only what is on the screen, and waiting. */

type Options = { class?: string; text?: string } & Record<string, string | boolean | undefined>;

export function make<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	options: Options = {},
	...inside: (Node | string)[]
): HTMLElementTagNameMap[K] {
	const made = document.createElement(tag);
	for (const [name, value] of Object.entries(options)) {
		if (value === undefined || value === false) continue;
		if (name === "class") made.className = String(value);
		else if (name === "text") made.textContent = String(value);
		else made.setAttribute(name, value === true ? "" : value);
	}
	made.append(...inside);
	return made;
}

export function find<T extends Element = HTMLElement>(within: ParentNode, selector: string): T {
	const found = within.querySelector<T>(selector);
	if (!found) throw new Error(`The page has no ${selector}`);
	return found;
}

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Calls `draw` once a frame, but only while `shown` is on the screen and `draw` still returns true. */
export function whileShown(
	shown: Element,
	draw: (seconds: number) => boolean,
): { wake(): void; visible(): boolean } {
	let visible = false;
	let frame = 0;
	let before = 0;
	const tick = (now: number) => {
		frame = 0;
		const passed = Math.min((now - before) / 1000, 0.1);
		before = now;
		if (visible && draw(passed)) frame = requestAnimationFrame(tick);
	};
	const wake = () => {
		if (frame || !visible) return;
		before = performance.now();
		frame = requestAnimationFrame(tick);
	};
	new IntersectionObserver(([seen]) => {
		visible = seen?.isIntersecting ?? false;
		wake();
	}).observe(shown);
	return { wake, visible: () => visible };
}

/** Calls `begin` once, a little before `shown` comes onto the screen. */
export function onApproach(shown: Element, begin: () => void): void {
	const watch = new IntersectionObserver(
		([seen]) => {
			if (!seen?.isIntersecting) return;
			watch.disconnect();
			begin();
		},
		{ rootMargin: "70% 0px" },
	);
	watch.observe(shown);
}
