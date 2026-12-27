/** The little WebGL2 that the running pictures share: programs, float textures, drawing one full rectangle. */

export type Uniforms = Record<string, number | readonly number[]>;

export interface Program {
	/** Draws into `target` (null = the canvas) with textures bound to units 0, 1, 2... in the order given. */
	draw(target: Surface | null, textures: Record<string, WebGLTexture>, uniforms: Uniforms): void;
}

export interface Surface {
	texture: WebGLTexture;
	buffer: WebGLFramebuffer;
	width: number;
	height: number;
}

const CORNERS = `#version 300 es
out vec2 uv;
void main() {
	uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
	gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

export function context(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
	const gl = canvas.getContext("webgl2", {
		alpha: true,
		antialias: false,
		depth: false,
		premultipliedAlpha: true,
		powerPreference: "high-performance",
	});
	// Without float targets the simulations cannot run; the page then shows its plain text and pictures.
	if (!gl?.getExtension("EXT_color_buffer_float")) return null;
	// Without a graphics card the processor would have to draw, and the page would crawl: still pictures again.
	const names = gl.getExtension("WEBGL_debug_renderer_info");
	const card = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
	if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(card)) return null;
	gl.bindVertexArray(gl.createVertexArray());
	return gl;
}

function shader(gl: WebGL2RenderingContext, kind: number, source: string): WebGLShader {
	const made = gl.createShader(kind);
	if (!made) throw new Error("The graphics card gave no shader");
	gl.shaderSource(made, source);
	gl.compileShader(made);
	return made;
}

/**
 * Compiles all of `fragments` at once. Asking for a result makes the page wait for the compiler, a second or more on a
 * slow phone, so the answer is only fetched when the browser says that it is there.
 */
export async function programs<Name extends string>(
	gl: WebGL2RenderingContext,
	fragments: Record<Name, string>,
): Promise<Record<Name, Program>> {
	const begun = Object.entries<string>(fragments).map(([name, fragment]) => {
		const made = gl.createProgram();
		const corners = shader(gl, gl.VERTEX_SHADER, CORNERS);
		const colours = shader(gl, gl.FRAGMENT_SHADER, `#version 300 es\nprecision highp float;\n${fragment}`);
		gl.attachShader(made, corners);
		gl.attachShader(made, colours);
		gl.linkProgram(made);
		return { name, made, parts: [corners, colours] };
	});
	const parallel = gl.getExtension("KHR_parallel_shader_compile");
	if (parallel)
		while (
			!gl.isContextLost() &&
			!begun.every(({ made }) => gl.getProgramParameter(made, parallel.COMPLETION_STATUS_KHR))
		)
			await new Promise((next) => setTimeout(next, 16));
	for (const { made, parts } of begun)
		if (!gl.getProgramParameter(made, gl.LINK_STATUS) && !gl.isContextLost())
			throw new Error(
				parts.map((part) => gl.getShaderInfoLog(part)).join("") || String(gl.getProgramInfoLog(made)),
			);
	return Object.fromEntries(begun.map(({ name, made }) => [name, ready(gl, made)])) as Record<Name, Program>;
}

function ready(gl: WebGL2RenderingContext, made: WebGLProgram): Program {
	const places = new Map<string, WebGLUniformLocation | null>();
	const place = (name: string) => {
		if (!places.has(name)) places.set(name, gl.getUniformLocation(made, name));
		return places.get(name) ?? null;
	};
	return {
		draw(target, textures, uniforms) {
			gl.useProgram(made);
			gl.bindFramebuffer(gl.FRAMEBUFFER, target?.buffer ?? null);
			gl.viewport(0, 0, target?.width ?? gl.canvas.width, target?.height ?? gl.canvas.height);
			Object.entries(textures).forEach(([name, texture], unit) => {
				gl.activeTexture(gl.TEXTURE0 + unit);
				gl.bindTexture(gl.TEXTURE_2D, texture);
				gl.uniform1i(place(name), unit);
			});
			for (const [name, value] of Object.entries(uniforms)) {
				if (typeof value === "number") gl.uniform1f(place(name), value);
				else if (value.length === 2) gl.uniform2fv(place(name), value);
				else if (value.length === 3) gl.uniform3fv(place(name), value);
				else gl.uniform4fv(place(name), value);
			}
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		},
	};
}

export function surface(gl: WebGL2RenderingContext, width: number, height: number, repeat = false): Surface {
	const texture = gl.createTexture();
	const buffer = gl.createFramebuffer();
	gl.bindTexture(gl.TEXTURE_2D, texture);
	// Phones often cannot blend between 32-bit points. 16 bits are coarser, but every card can blend them.
	if (gl.getExtension("OES_texture_float_linear"))
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, null);
	else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
	const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
	gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
	return { texture, buffer, width, height };
}

export function drop(gl: WebGL2RenderingContext, ...surfaces: (Surface | null)[]): void {
	for (const s of surfaces) {
		if (!s) continue;
		gl.deleteTexture(s.texture);
		gl.deleteFramebuffer(s.buffer);
	}
}

/** A texture made from a drawn canvas, with smaller copies for sampling it coarsely. */
export function picture(gl: WebGL2RenderingContext, from: TexImageSource): WebGLTexture {
	const texture = gl.createTexture();
	gl.bindTexture(gl.TEXTURE_2D, texture);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
	gl.generateMipmap(gl.TEXTURE_2D);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	return texture;
}
