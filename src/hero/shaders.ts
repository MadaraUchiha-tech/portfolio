/**
 * The living name. Two things run on one grid: the waves (a complex Ginzburg-Landau field, the physics of Quanta) and
 * the tissue they live in, which fills the letters and grows back from its edges where it was torn.
 *
 * Texture channels: r, g = the wave (a complex number), b = tissue (0 to 1), a = how fresh the tissue is (1 = just torn).
 */
export const STEP = `
uniform sampler2D field, letters;
uniform vec2 cell, from, to;
uniform float radius, tear, seed, alpha, beta, grow;
in vec2 uv;
out vec4 next;

float along(vec2 p) {
	vec2 a = from, d = to - from;
	return distance(p, a + d * clamp(dot(p - a, d) / max(dot(d, d), 1e-6), 0.0, 1.0));
}
float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }

void main() {
	vec4 c = texture(field, uv);
	vec4 near = texture(field, uv + vec2(cell.x, 0)) + texture(field, uv - vec2(cell.x, 0))
		+ texture(field, uv + vec2(0, cell.y)) + texture(field, uv - vec2(0, cell.y));
	vec4 far = texture(field, uv + cell) + texture(field, uv - cell)
		+ texture(field, uv + vec2(cell.x, -cell.y)) + texture(field, uv + vec2(-cell.x, cell.y));
	vec4 spread = (4.0 * near + far - 20.0 * c) / 6.0;

	float home = smoothstep(0.35, 0.65, textureLod(letters, uv, 2.0).r);
	vec2 z = c.rg;
	float size = dot(z, z);
	vec2 bend = spread.rg + alpha * vec2(-spread.g, spread.r);
	vec2 brake = size * (z + beta * vec2(-z.y, z.x));
	float drive = mix(-0.35, 1.0, c.b);
	z += 0.12 * (drive * z + 0.9 * bend - brake);

	float tissue = c.b + 0.12 * (0.55 * spread.b * home + grow * c.b * (home - c.b) - 0.5 * c.b * (1.0 - home));
	tissue += 0.00002 * home;
	float fresh = c.a * 0.9955;

	float hit = tear * (1.0 - smoothstep(radius * 0.75, radius * 1.1, along(uv / cell)));
	if (hit > 0.0) {
		float turn = 6.2832 * noise(floor(uv / cell / 7.0));
		z = mix(z, 0.9 * vec2(cos(turn), sin(turn)), hit);
		tissue *= 1.0 - hit;
		fresh = max(fresh, hit);
	}
	next = vec4(z, clamp(tissue, 0.0, 1.0), fresh);
}`;

export const BEGIN = `
uniform sampler2D letters;
uniform vec2 cell;
uniform float seed, whole;
in vec2 uv;
out vec4 next;
float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }
void main() {
	float home = smoothstep(0.35, 0.65, textureLod(letters, uv, 2.0).r);
	float turn = 6.2832 * noise(floor(uv / cell / 9.0));
	float seedling = step(0.988, noise(floor(uv / cell / 6.0) + 3.7));
	next = vec4(0.7 * cos(turn), 0.7 * sin(turn), home * max(whole, seedling), 1.0 - whole);
}`;

export const LOOK = `
uniform sampler2D field, letters;
uniform vec2 cell, pixels;
uniform vec3 ground, deep, mid, hot, light;
uniform float relief, sheen;
in vec2 uv;
out vec4 colour;

// Smooth sampling between the cells of the coarse grid (B-spline), so that its squares never show.
vec4 smoothly(vec2 at) {
	vec2 p = at / cell - 0.5, f = fract(p);
	p -= f;
	vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
	vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
	vec2 w2 = (1.0 + 3.0 * f + 3.0 * f * f - 3.0 * f * f * f) / 6.0;
	vec2 w3 = f * f * f / 6.0;
	vec2 a = w0 + w1, b = w2 + w3;
	vec2 s = p - 0.5 + w1 / a, t = p + 1.5 + w3 / b;
	return a.y * (a.x * texture(field, (vec2(s.x, s.y) + 0.5) * cell) + b.x * texture(field, (vec2(t.x, s.y) + 0.5) * cell))
		+ b.y * (a.x * texture(field, (vec2(s.x, t.y) + 0.5) * cell) + b.x * texture(field, (vec2(t.x, t.y) + 0.5) * cell));
}

void main() {
	vec4 c = smoothly(uv);
	vec2 e = cell * 0.9;
	vec4 r = smoothly(uv + vec2(e.x, 0)), l = smoothly(uv - vec2(e.x, 0));
	vec4 u = smoothly(uv + vec2(0, e.y)), d = smoothly(uv - vec2(0, e.y));

	float ink = texture(letters, uv).r;
	float edge = fwidth(c.b) + 0.02;
	float alive = smoothstep(0.42 - edge, 0.42 + edge, c.b);
	float body = ink * alive;

	// The wave is a relief: its slope catches the light like thick wet paint.
	vec2 slope = vec2(r.r - l.r, u.r - d.r) * relief + vec2(r.b - l.b, u.b - d.b) * 1.6;
	vec3 n = normalize(vec3(-slope, 1.0));
	vec3 lamp = normalize(vec3(-0.45, 0.75, 0.62));
	float lit = dot(n, lamp);
	float shine = pow(max(dot(reflect(-lamp, n), vec3(0, 0, 1)), 0.0), 38.0);
	float rim = pow(1.0 - n.z, 1.5);

	float wave = c.r;
	vec3 paint = mix(deep, mid, smoothstep(-0.35, 0.75, wave));
	paint = mix(paint, hot, smoothstep(0.02, 0.5, c.a) * smoothstep(-0.7, 0.55, wave));
	paint *= 0.72 + 0.5 * lit;
	// Like a beetle's shell: where the surface leans away, a thin film turns the light gold, rose and violet.
	float lean = 1.0 - n.z;
	vec3 film = 0.5 + 0.5 * cos(6.2832 * (vec3(0.02, 0.36, 0.68) + 1.35 * lean + 0.12 * wave + 0.25 * uv.x));
	paint = mix(paint, film * (0.45 + 0.75 * lit), sheen * smoothstep(0.03, 0.5, lean));
	paint += light * (0.9 * shine + 0.22 * rim * max(n.y, 0.0));

	// Torn waves run out over the ground for a moment and fade.
	float loose = (1.0 - body) * clamp(length(c.rg), 0.0, 1.0) * smoothstep(0.02, 0.4, c.a);
	vec3 around = mix(ground, hot, 0.85 * loose * smoothstep(0.1, 0.55, wave));
	colour = vec4(mix(around, paint, body), 1.0);
}`;
