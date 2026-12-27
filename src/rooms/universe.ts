import { context, drop, type Program, programs, type Surface, surface } from "../gl/gl.ts";
import { calm, find, make, onApproach, whileShown } from "../page.ts";

/** Quanta's own field equation with two of its thirteen laws set free: how waves spread, and how strong ones slow down. */
const STEP = `
uniform sampler2D field, shore;
uniform vec2 cell, from, to, turn[8];
uniform float radius, spin, stir, r, dt, D, alpha, beta;
in vec2 uv;
out vec4 next;
vec2 times(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
void main() {
	const vec2 AT[8] = vec2[8](vec2(-1, 1), vec2(0, 1), vec2(1, 1), vec2(-1, 0), vec2(1, 0), vec2(-1, -1), vec2(0, -1), vec2(1, -1));
	vec2 z = texture(field, uv).rg, s = vec2(0);
	for (int k = 0; k < 8; k++) s += times(turn[k], texture(field, uv + AT[k] * cell).rg);
	float land = texture(shore, uv).r;
	vec2 keep = vec2(1.0 + dt * (r - D), 0.0) - dt * dot(z, z) * vec2(1.0, beta);
	z = times(z, keep) + dt * D / 8.0 * times(vec2(1.0, alpha), s);
	z *= 1.0 - 0.35 * land;
	vec2 p = uv / cell, d = to - from;
	vec2 near = from + d * clamp(dot(p - from, d) / max(dot(d, d), 1e-6), 0.0, 1.0);
	vec2 q = p - near;
	float far = length(q);
	float hand = stir * smoothstep(radius, radius * 0.6, far);
	float turned = spin * atan(q.y, q.x) + far * 0.35;
	z = mix(z, min(1.0, far / 2.5) * vec2(cos(turned), sin(turned)), hand);
	float size = length(z);
	next = vec4(size > 1.0 ? z / size : z, 0.0, 1.0);
}`;

const BEGIN = `
uniform vec2 cell;
uniform float seed;
in vec2 uv;
out vec4 next;
float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }
void main() {
	float turned = 6.2832 * noise(floor(uv / cell / 34.0));
	next = vec4(0.8 * cos(turned), 0.8 * sin(turned), 0.0, 1.0);
}`;

/** The phase is the colour, the strength is the light; the slope of the wave makes it look like silk. */
const LOOK = `
uniform sampler2D field;
uniform vec2 cell;
in vec2 uv;
out vec4 colour;
const vec3 PAL[5] = vec3[5](vec3(0.10, 0.07, 0.40), vec3(0.02, 0.62, 0.62), vec3(1.0, 0.82, 0.42), vec3(1.0, 0.36, 0.28), vec3(0.62, 0.17, 0.66));
vec3 hue(float turned) {
	float t = fract(turned / 6.2831853 + 0.5) * 5.0;
	int i = int(t);
	return mix(PAL[i % 5], PAL[(i + 1) % 5], smoothstep(0.0, 1.0, fract(t)));
}
vec2 smoothly(vec2 at) {
	vec2 p = at / cell - 0.5, f = fract(p);
	p -= f;
	vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
	vec2 w2 = (1.0 + 3.0 * f + 3.0 * f * f - 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0;
	vec2 a = w0 + w1, b = w2 + w3, s = p - 0.5 + w1 / a, t = p + 1.5 + w3 / b;
	return a.y * (a.x * texture(field, (s + 0.5) * cell).rg + b.x * texture(field, (vec2(t.x, s.y) + 0.5) * cell).rg)
		+ b.y * (a.x * texture(field, (vec2(s.x, t.y) + 0.5) * cell).rg + b.x * texture(field, (t + 0.5) * cell).rg);
}
void main() {
	vec2 z = smoothly(uv), e = cell * 1.1;
	vec2 dx = smoothly(uv + vec2(e.x, 0)) - smoothly(uv - vec2(e.x, 0));
	vec2 dy = smoothly(uv + vec2(0, e.y)) - smoothly(uv - vec2(0, e.y));
	float m = length(z), turned = atan(z.y, z.x);
	vec3 n = normalize(vec3(-dx.x * 1.4, -dy.x * 1.4, 1.0));
	vec3 lamp = normalize(vec3(-0.5, 0.7, 0.55));
	float shine = pow(max(dot(reflect(-lamp, n), vec3(0, 0, 1)), 0.0), 26.0);
	vec3 night = vec3(0.043, 0.031, 0.125);
	vec3 c = mix(night, hue(turned) * (0.62 + 0.55 * dot(n, lamp)), smoothstep(0.02, 0.85, m));
	c += vec3(1.0, 0.95, 0.88) * shine * 0.5 * smoothstep(0.3, 0.9, m);
	colour = vec4(c, 1.0);
}`;

const R = 0.32;
const DT = 0.25;
const TWIST = 0.12;
/** Below this many radians from point to point there are no waves to speak of. */
const SLOPE = 0.1;
export const LIMIT = 2.5;

/** Benjamin and Feir: below zero, no plane wave is stable, and the field falls into turbulence. */
export const stability = (alpha: number, beta: number) => 1 + alpha * beta;

/**
 * What the field is doing, in words. `unrest` is how much the strength of a point changes from one look to the next,
 * `slope` how far the phase turns from one point to its neighbour (both averaged over the points looked at). Measured
 * under twelve laws: rolling waves stay below 0.01 in the first, drifting spirals are near 0.04, storms above 0.12.
 */
export function describe(unrest: number, slope: number): string {
	if (unrest > 0.12) return "Storm. Waves tear as fast as they form.";
	if (unrest > 0.02) return "Restless. Waves form and break.";
	if (slope < SLOPE) return "Still. The colours turn together, with hardly a wave.";
	return "Calm. Waves roll out from their centres.";
}

export function startUniverse(room: HTMLElement): void {
	const canvas = find<HTMLCanvasElement>(room, ".universe-canvas");
	const laws = find(room, ".laws");
	const law = { alpha: 1.5, beta: -0.1 };

	// The square: across is alpha, up is beta. Its shape shows where the storm begins.
	const pad = make("div", { class: "laws-pad" });
	const point = make("i", { class: "laws-point" });
	const inputs = (["alpha", "beta"] as const).map((name) => {
		const input = make("input", {
			type: "range",
			min: String(-LIMIT),
			max: String(LIMIT),
			step: "0.05",
			value: String(law[name]),
			"aria-label":
				name === "alpha" ? "How fast waves spread (alpha)" : "How much strong waves slow down (beta)",
		});
		input.addEventListener("input", () => {
			law[name] = Number(input.value);
			show();
		});
		return input;
	});
	const steps = 60;
	const edge: string[] = [];
	const at = (v: number) => ((v + LIMIT) / (2 * LIMIT)) * 100;
	for (let i = 0; i <= steps; i++) {
		const a = 1 / LIMIT + (i / steps) * (LIMIT - 1 / LIMIT);
		edge.push(`${at(a)},${100 - at(-1 / a)}`);
	}
	const other = edge.map((pair) =>
		pair
			.split(",")
			.map((v) => 100 - Number(v))
			.join(","),
	);
	pad.insertAdjacentHTML(
		"beforeend",
		`<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="${edge.join(" ")} 100,100"/><polygon points="${other.join(" ")} 0,0"/></svg>`,
	);
	pad.append(
		make("span", { class: "storm", text: "storm" }),
		make("span", { class: "storm", text: "storm" }),
		point,
		...inputs,
	);
	const said = make("p", { class: "laws-said", "aria-live": "polite" });
	const sum = make("p", { class: "laws-sum" });
	laws.append(pad, make("div", {}, said, sum));

	const gl = context(canvas);
	let steppers: { step: Program; begin: Program; look: Program } | null = null;
	let now: Surface | null = null;
	let then: Surface | null = null;
	let shore: WebGLTexture | null = null;
	let hand: { from: [number, number]; to: [number, number]; spin: number } | null = null;

	const say = (words: string) => {
		if (said.textContent !== words) said.textContent = words;
	};
	/** Without a graphics card there is only a picture, and the words say what the laws would do. */
	function giveUp(): void {
		steppers = null;
		now = then = null;
		room.classList.add("is-still");
		foresee();
	}
	const foresee = () =>
		say(
			stability(law.alpha, law.beta) < 0
				? "Here the waves would tear as fast as they form."
				: "Here the waves would roll out from their centres.",
		);

	function show(): void {
		point.style.left = `${at(law.alpha)}%`;
		point.style.top = `${100 - at(law.beta)}%`;
		inputs.forEach((input, i) => {
			input.value = String(i === 0 ? law.alpha : law.beta);
		});
		sum.textContent = `1 + αβ = ${stability(law.alpha, law.beta).toFixed(2).replace("-", "−")}`;
		pad.classList.toggle("is-storm", stability(law.alpha, law.beta) < 0);
		if (room.classList.contains("is-still")) foresee();
		loop.wake();
	}

	const grab = (e: PointerEvent) => {
		const box = pad.getBoundingClientRect();
		const clamp = (v: number) => Math.max(-LIMIT, Math.min(LIMIT, Math.round(v * 20) / 20));
		law.alpha = clamp(((e.clientX - box.left) / box.width) * 2 * LIMIT - LIMIT);
		law.beta = clamp(LIMIT - ((e.clientY - box.top) / box.height) * 2 * LIMIT);
		show();
	};
	pad.addEventListener("pointerdown", (e) => {
		pad.setPointerCapture(e.pointerId);
		e.preventDefault();
		inputs[0]?.focus({ preventScroll: true });
		grab(e);
	});
	pad.addEventListener("pointermove", (e) => {
		if (pad.hasPointerCapture(e.pointerId)) grab(e);
	});

	function layOut(): void {
		if (!gl || !steppers) return;
		const box = canvas.getBoundingClientRect();
		const dense = Math.min(devicePixelRatio, 1.5);
		canvas.width = Math.round(box.width * dense);
		canvas.height = Math.round(box.height * dense);
		const scale = Math.max(3.1, Math.sqrt((box.width * box.height) / 110_000));
		drop(gl, now, then);
		now = surface(gl, Math.round(box.width / scale), Math.round(box.height / scale), true);
		then = surface(gl, now.width, now.height, true);
		const cell: [number, number] = [1 / now.width, 1 / now.height];

		// Words need a quiet place: the field dies down under them, and the waves end at its shore.
		const drawn = new OffscreenCanvas(now.width, now.height);
		const pen = drawn.getContext("2d");
		if (!pen) return;
		pen.fillStyle = "#000";
		pen.fillRect(0, 0, drawn.width, drawn.height);
		pen.filter = "blur(7px)";
		pen.fillStyle = "#fff";
		for (const quiet of room.querySelectorAll<HTMLElement>("h2, .lead, .laws, .about, .links")) {
			const range = document.createRange();
			range.selectNodeContents(quiet);
			for (const part of quiet.matches(".laws") ? [quiet.getBoundingClientRect()] : range.getClientRects()) {
				pen.beginPath();
				const pad = 7;
				pen.roundRect(
					(part.left - box.left) / scale - pad,
					(part.top - box.top) / scale - (quiet.matches("h2") ? -4 : pad / 2),
					part.width / scale + 2 * pad,
					part.height / scale + (quiet.matches("h2") ? -8 : pad),
					14,
				);
				pen.fill();
			}
		}
		if (shore) gl.deleteTexture(shore);
		shore = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, shore);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawn);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

		steppers.begin.draw(now, {}, { cell, seed: Math.random() * 9 });
		run(1400);
		paint();
	}

	function run(count: number): void {
		if (!steppers || !shore) return;
		// The scheme only stays stable below this spreading rate.
		const D = Math.min(1.2, 1.2 / (1.5 * DT * (1 + law.alpha ** 2)));
		const turn: Record<string, number[]> = {};
		for (let k = 0; k < 8; k++) turn[`turn[${k}]`] = [Math.cos((TWIST * k) / 8), Math.sin((TWIST * k) / 8)];
		for (let i = 0; i < count; i++) {
			if (!now || !then) return;
			steppers.step.draw(
				then,
				{ field: now.texture, shore },
				{
					...turn,
					cell: [1 / now.width, 1 / now.height],
					from: hand?.from ?? [0, 0],
					to: hand?.to ?? [0, 0],
					spin: hand?.spin ?? 1,
					stir: hand ? 1 : 0,
					radius: 13,
					r: R,
					dt: DT,
					D,
					alpha: law.alpha,
					beta: law.beta,
				},
			);
			[now, then] = [then, now];
			if (hand) hand = null;
		}
	}

	function paint(): void {
		if (now) steppers?.look.draw(null, { field: now.texture }, { cell: [1 / now.width, 1 / now.height] });
	}

	const SAMPLE = 64;
	let before: Float32Array | null = null;
	let frames = 0;
	/** Looks at a square of the field to the left of the laws, twice a few steps apart, and says what it saw. */
	function measure(): void {
		if (!gl || !now) return;
		const seen = new Float32Array(SAMPLE * SAMPLE * 4);
		gl.bindFramebuffer(gl.FRAMEBUFFER, now.buffer);
		gl.readPixels(
			Math.round(now.width * 0.42),
			Math.round(now.height * 0.3),
			SAMPLE,
			SAMPLE,
			gl.RGBA,
			gl.FLOAT,
			seen,
		);
		if (!before) {
			before = seen;
			return;
		}
		let unrest = 0;
		let slope = 0;
		for (let i = 0; i + 4 < seen.length; i += 4) {
			const [a, b, c, d] = [seen[i] ?? 0, seen[i + 1] ?? 0, before[i] ?? 0, before[i + 1] ?? 0];
			unrest += Math.abs(Math.hypot(a, b) - Math.hypot(c, d));
			const [e, f] = [seen[i + 4] ?? 0, seen[i + 5] ?? 0];
			slope += Math.abs(Math.atan2(b * e - a * f, a * e + b * f));
		}
		before = null;
		say(describe(unrest / SAMPLE ** 2, slope / SAMPLE ** 2));
	}

	const loop = whileShown(canvas, () => {
		if (!steppers || !now) return false;
		if (calm()) {
			// One still picture for every change, looked at twice within it.
			before = null;
			run(400);
			measure();
			run(48);
			measure();
			paint();
			return false;
		}
		run(6);
		paint();
		frames += 1;
		if (frames % 40 === 0 || frames % 40 === 8) measure();
		return true;
	});

	const place = (e: PointerEvent): [number, number] => {
		const box = canvas.getBoundingClientRect();
		const [w, h] = [now?.width ?? 1, now?.height ?? 1];
		return [((e.clientX - box.left) / box.width) * w, h - ((e.clientY - box.top) / box.height) * h];
	};
	let last: [number, number] | null = null;
	let spin = 1;
	canvas.addEventListener("pointerdown", (e) => {
		last = place(e);
		spin = -spin;
		hand = { from: last, to: last, spin };
		loop.wake();
	});
	canvas.addEventListener("pointermove", (e) => {
		if (e.pointerType !== "mouse" && !e.buttons) return;
		const here = place(e);
		if (last && Math.hypot(here[0] - last[0], here[1] - last[1]) < 1.5) return;
		hand = { from: last ?? here, to: here, spin };
		last = here;
		loop.wake();
	});
	canvas.addEventListener("pointerleave", () => {
		last = null;
	});

	if (gl) {
		let waiting = 0;
		const measured = new ResizeObserver(() => {
			clearTimeout(waiting);
			waiting = window.setTimeout(() => {
				layOut();
				loop.wake();
			}, 80);
		});
		onApproach(room, async () => {
			try {
				steppers = await programs(gl, { step: STEP, begin: BEGIN, look: LOOK });
				measured.observe(canvas);
			} catch (reason) {
				console.error(reason);
				giveUp();
			}
		});
		canvas.addEventListener("webglcontextlost", () => {
			measured.disconnect();
			giveUp();
		});
	} else giveUp();
	show();
}
