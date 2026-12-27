import { context, drop, picture, programs, type Surface, surface } from "../gl/gl.ts";
import { BEGIN, LOOK, STEP } from "./shaders.ts";

type Point = [number, number];

const STEPS_PER_FRAME = 7;

/** "#rrggbb" as the three numbers a shader wants. */
export function colour(hex: string): [number, number, number] {
	const v = Number.parseInt(hex.trim().slice(1), 16);
	return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/**
 * Lays the running name over the heading's own text. The heading stays in the page for everybody who cannot see the
 * canvas; it is only made transparent once the first picture is there.
 */
export async function startHero(
	stage: HTMLElement,
	canvas: HTMLCanvasElement,
	lines: HTMLElement[],
): Promise<void> {
	const gl = context(canvas);
	if (!gl) return;
	const calm = matchMedia("(prefers-reduced-motion: reduce)");
	const { step, begin, look } = await programs(gl, { step: STEP, begin: BEGIN, look: LOOK });

	let now: Surface | null = null;
	let then: Surface | null = null;
	let letters: WebGLTexture | null = null;
	let scale = 1;
	let last: Point | null = null;
	let to: Point | null = null;
	let visible = true;
	let frame = 0;
	let demo = 0;

	function layOut(): void {
		if (!gl) return;
		const box = canvas.getBoundingClientRect();
		const dense = Math.min(devicePixelRatio, 2);
		canvas.width = Math.round(box.width * dense);
		canvas.height = Math.round(box.height * dense);
		const drawn = new OffscreenCanvas(canvas.width, canvas.height);
		const pen = drawn.getContext("2d");
		if (!pen) return;
		pen.fillStyle = "#000";
		pen.fillRect(0, 0, drawn.width, drawn.height);
		pen.fillStyle = "#fff";
		pen.textBaseline = "alphabetic";
		for (const line of lines) {
			const at = line.getBoundingClientRect();
			const style = getComputedStyle(line);
			pen.font = `${Number.parseFloat(style.fontSize) * dense}px ${style.fontFamily}`;
			const text = line.textContent ?? "";
			const size = pen.measureText(text);
			// On a phone the heading is stretched, and so are the letters drawn here.
			const tall = at.height / line.offsetHeight;
			pen.setTransform(
				1,
				0,
				0,
				tall,
				(at.left - box.left) * dense,
				(at.top - box.top + at.height / 2) * dense,
			);
			pen.fillText(text, 0, (size.fontBoundingBoxAscent - size.fontBoundingBoxDescent) / 2);
			pen.resetTransform();
		}
		if (letters) gl.deleteTexture(letters);
		letters = picture(gl, drawn);
		// About one cell of the simulation for every three points of the page.
		scale = Math.max(box.width / 520, box.height / 520, 2.2);
		drop(gl, now, then);
		const w = Math.round(box.width / scale);
		const h = Math.round(box.height / scale);
		now = surface(gl, w, h);
		then = surface(gl, w, h);
		begin.draw(
			now,
			{ letters },
			{ cell: [1 / w, 1 / h], seed: Math.random() * 9, whole: calm.matches ? 1 : 0 },
		);
		run(calm.matches ? 900 : 60, false);
	}

	function run(steps: number, tearing: boolean): void {
		for (let i = 0; i < steps; i++) {
			if (!now || !then || !letters) return;
			const a = last ?? to ?? [0, 0];
			const b = to ?? a;
			step.draw(
				then,
				{ field: now.texture, letters },
				{
					cell: [1 / now.width, 1 / now.height],
					from: [a[0] / scale, now.height - a[1] / scale],
					to: [b[0] / scale, now.height - b[1] / scale],
					radius: Math.max(22, stage.clientWidth * 0.03) / scale,
					tear: tearing && i === 0 ? 1 : 0,
					seed: Math.random() * 9,
					alpha: 0.4,
					beta: -1.15,
					grow: 0.3,
				},
			);
			[now, then] = [then, now];
		}
	}

	function paint(): void {
		if (!now || !letters || gl?.isContextLost()) return;
		const style = getComputedStyle(stage);
		const ink = (name: string) => colour(style.getPropertyValue(name));
		look.draw(
			null,
			{ field: now.texture, letters },
			{
				cell: [1 / now.width, 1 / now.height],
				pixels: [canvas.width, canvas.height],
				ground: ink("--ground"),
				deep: ink("--wave-deep"),
				mid: ink("--wave-mid"),
				hot: ink("--hot"),
				light: ink("--wave-light"),
				relief: 1.5,
				sheen: 0.62,
			},
		);
		stage.classList.add("is-running");
	}

	/** Once, soon after the start, something tears through the name: that shows what a pointer can do here. */
	function demonstrate(): void {
		const box = canvas.getBoundingClientRect();
		const line = lines[0]?.getBoundingClientRect();
		if (!line || demo < 0) return;
		demo += 1;
		const t = (demo - 95) / 34;
		if (t > 1.05) demo = -1;
		if (t < 0 || t > 1.05) return;
		last = to;
		to = [
			line.left - box.left + line.width * (0.12 + 0.72 * t),
			line.top - box.top + line.height * (0.78 - 0.5 * t + 0.1 * Math.sin(t * 9)),
		];
		run(1, last !== null);
		if (t > 1) last = to = null;
	}

	function tick(): void {
		frame = 0;
		if (!visible || gl?.isContextLost()) return;
		demonstrate();
		run(STEPS_PER_FRAME, false);
		paint();
		frame = requestAnimationFrame(tick);
	}

	const wake = () => {
		if (!frame && visible && !calm.matches) frame = requestAnimationFrame(tick);
	};

	stage.addEventListener("pointermove", (e) => {
		if (!e.isPrimary) return;
		const box = canvas.getBoundingClientRect();
		demo = -1;
		last = to;
		to = [e.clientX - box.left, e.clientY - box.top];
		if (last) run(1, true);
		if (calm.matches) {
			run(4, false);
			paint();
		}
	});
	stage.addEventListener("pointerdown", (e) => {
		const box = canvas.getBoundingClientRect();
		demo = -1;
		last = to = [e.clientX - box.left, e.clientY - box.top];
		run(1, true);
	});
	stage.addEventListener("pointerleave", () => {
		last = to = null;
	});

	let waiting = 0;
	new ResizeObserver(() => {
		clearTimeout(waiting);
		waiting = window.setTimeout(() => {
			layOut();
			paint();
			wake();
		}, 120);
	}).observe(canvas);
	new IntersectionObserver(([seen]) => {
		visible = seen?.isIntersecting ?? true;
		wake();
	}).observe(canvas);
	matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);
	canvas.addEventListener("webglcontextlost", () => stage.classList.remove("is-running"));
}
