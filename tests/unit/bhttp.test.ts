import { describe, expect, it } from "vitest";
import {
	encodeRequest,
	explain,
	type Field,
	type Outcome,
	type Part,
	type Reply,
	SITE_FILES,
	serve,
} from "../../src/bhttp/protocol.ts";

// ---------------------------------------------------------------------------------- helpers

const NOW = new Date(Date.UTC(2026, 9, 8, 9, 34, 16)); // Thu, 08 Oct 2026 09:34:16 GMT, as in docs/capture.txt
const HOSTY: Field[] = [
	{ name: "host", value: "localhost:9000" },
	{ name: "user-agent", value: "bcurl/1" },
	{ name: "accept", value: "*/*" },
];

const fromHex = (h: string) => Uint8Array.from(h.match(/../g)?.map((x) => Number.parseInt(x, 16)) ?? []);
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const cat = (...xs: Uint8Array[]) => {
	const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0));
	let o = 0;
	for (const x of xs) {
		out.set(x, o);
		o += x.length;
	}
	return out;
};

function frame(type: number, flags: number, id: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
	return cat(
		Uint8Array.of(
			payload.length >> 8,
			payload.length & 255,
			type,
			flags,
			id >>> 24,
			(id >>> 16) & 255,
			(id >>> 8) & 255,
			id & 255,
		),
		payload,
	);
}

const STATIC = [
	"",
	":method",
	":path",
	":status",
	"host",
	"user-agent",
	"accept",
	"content-type",
	"content-length",
	"server",
	"date",
];
function field(name: string, value: string | Uint8Array, literal = false): Uint8Array {
	const v = typeof value === "string" ? ascii(value) : value;
	const idx = STATIC.indexOf(name);
	const head = idx > 0 && !literal ? Uint8Array.of(idx) : cat(Uint8Array.of(0, name.length), ascii(name));
	return cat(head, Uint8Array.of(v.length >> 8, v.length & 255), v);
}
const block = (...fs: Uint8Array[]) => cat(...fs);
const getBlock = (path: string, method = "GET") =>
	block(field(":method", method), field(":path", path), field("host", "test"));
const request = (id: number, payload: Uint8Array, flags = 1) => frame(1, flags, id, payload);
const get = (path: string, id = 1, method = "GET") => request(id, getBlock(path, method));

/** An independent reader of the server's answer: frames, then responses. */
function readFrames(raw: Uint8Array) {
	const out: { type: number; flags: number; id: number; payload: Uint8Array }[] = [];
	let p = 0;
	while (p < raw.length) {
		expect(p + 8).toBeLessThanOrEqual(raw.length);
		const len = ((raw[p] as number) << 8) | (raw[p + 1] as number);
		const id =
			((raw[p + 4] as number) * 2 ** 24 +
				((raw[p + 5] as number) << 16) +
				((raw[p + 6] as number) << 8) +
				(raw[p + 7] as number)) >>>
			0;
		out.push({
			type: raw[p + 2] as number,
			flags: raw[p + 3] as number,
			id,
			payload: raw.subarray(p + 8, p + 8 + len),
		});
		p += 8 + len;
	}
	expect(p).toBe(raw.length);
	return out;
}

function decodeBlock(b: Uint8Array): Field[] {
	const fs: Field[] = [];
	let i = 0;
	while (i < b.length) {
		const pre = b[i++] as number;
		let name: string;
		if (pre === 0) {
			const n = b[i++] as number;
			name = text(b.subarray(i, i + n));
			i += n;
		} else name = STATIC[pre] as string;
		const vl = ((b[i] as number) << 8) | (b[i + 1] as number);
		i += 2;
		fs.push({ name, value: text(b.subarray(i, i + vl)) });
		i += vl;
	}
	return fs;
}

/** Rebuilds the replies from the raw bytes alone. */
function answersOf(raw: Uint8Array): Reply[] {
	const replies: Reply[] = [];
	let cur: (Reply & { chunks: Uint8Array[] }) | null = null;
	for (const f of readFrames(raw)) {
		if (f.type === 1) {
			const fields = decodeBlock(f.payload);
			cur = { id: f.id, status: Number(fields[0]?.value), fields, body: new Uint8Array(0), chunks: [] };
			replies.push(cur);
			if (f.flags & 1) cur = null;
		} else if (f.type === 0 && cur) {
			cur.chunks.push(f.payload);
			if (f.flags & 1) cur = null;
		}
	}
	for (const r of replies) {
		const c = r as Reply & { chunks?: Uint8Array[] };
		r.body = cat(...(c.chunks ?? []));
		c.chunks = undefined;
		delete c.chunks;
	}
	return replies;
}

const statuses = (o: Outcome) => o.replies.map((r) => r.status);
const header = (r: Reply, name: string) => r.fields.find((f) => f.name === name)?.value;
const run = (bytes: Uint8Array, files?: Record<string, string | Uint8Array>) =>
	serve(bytes, files, { now: NOW });

function expectCoverage(bytes: Uint8Array, parts: Part[]) {
	let pos = 0;
	for (const p of parts) {
		expect(p.from).toBe(pos);
		expect(p.to).toBeGreaterThan(p.from);
		expect(p.name.length).toBeGreaterThan(0);
		expect(p.meaning.length).toBeGreaterThan(0);
		pos = p.to;
	}
	expect(pos).toBe(bytes.length);
}

// A small deterministic generator for the random tests.
function prng(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// ----------------------------------------------------------------------- spec and hexdump

const SPEC_REQUEST_HEX =
	"003501010000000101000347455402000b2f696e6465782e68746d6c04000e6c6f63616c686f73743a39303030050007626375726c2f310600032a2f2a";
const SPEC_RESPONSE_HEX =
	"00510100000000010300033230300900086273657276652f310a001d5468752c203038204f637420323032362030393a33343a313620474d54070018746578742f68746d6c3b20636861727365743d7574662d38080002333900270001000000013c21646f63747970652068746d6c3e0a3c68313e68656c6c6f2c2062696e6172793c2f68313e0a";

describe("the worked example of the spec", () => {
	const example = () => encodeRequest({ method: "GET", path: "/index.html", fields: HOSTY });

	it("encodes GET /index.html to the 61 bytes of docs/capture.txt", () => {
		expect(toHex(example())).toBe(SPEC_REQUEST_HEX);
	});

	it("is answered with the 136 bytes of docs/capture.txt", () => {
		const o = run(fromHex(SPEC_REQUEST_HEX));
		expect(toHex(o.raw)).toBe(SPEC_RESPONSE_HEX);
		expect(o.closed).toBe(false);
		expect(o.waiting).toBe(false);
		const [r] = o.replies;
		expect(r?.id).toBe(1);
		expect(r?.status).toBe(200);
		expect(r?.fields).toEqual([
			{ name: ":status", value: "200" },
			{ name: "server", value: "bserve/1" },
			{ name: "date", value: "Thu, 08 Oct 2026 09:34:16 GMT" },
			{ name: "content-type", value: "text/html; charset=utf-8" },
			{ name: "content-length", value: "39" },
		]);
		expect(text(r?.body ?? new Uint8Array())).toBe("<!doctype html>\n<h1>hello, binary</h1>\n");
		expect(o.why).toMatch(/\/index\.html/);
	});

	it("is split into the pieces of the spec", () => {
		const bytes = fromHex(SPEC_REQUEST_HEX);
		const parts = explain(bytes);
		expectCoverage(bytes, parts);
		expect(parts.slice(0, 4).map((p) => [p.from, p.to, p.name, p.meaning, p.ok])).toEqual([
			[0, 2, "Length", "53 bytes follow", true],
			[2, 3, "Type", "HEADERS", true],
			[3, 4, "Flags", "END: no body follows", true],
			[4, 8, "Request number", "request 1", true],
		]);
		expect(parts.every((p) => p.ok)).toBe(true);
		const values = parts.filter((p) => p.name === "Value").map((p) => p.meaning);
		expect(values[0]).toBe("method is GET");
		expect(values[1]).toBe("path is /index.html");
		// :method, :path, host, user-agent, accept: five fields of prefix, value length, value.
		expect(parts.filter((p) => p.name === "Field")).toHaveLength(5);
		expect(parts.filter((p) => p.name === "Value length")).toHaveLength(5);
	});

	it("names literal fields and flags", () => {
		const bytes = request(
			9,
			cat(field(":method", "GET", true), field(":path", "/", true), field("x-note", "hi")),
			0x03,
		);
		const parts = explain(bytes);
		expectCoverage(bytes, parts);
		expect(parts.map((p) => p.name)).toContain("Name length");
		expect(parts.find((p) => p.name === "Name" && p.meaning.includes("x-note"))?.ok).toBe(true);
		const flags = parts.find((p) => p.name === "Flags");
		expect(flags?.ok).toBe(false);
		expect(flags?.meaning).toMatch(/0x02/);
	});
});

describe("encodeRequest", () => {
	it("uses the static index for known names and the literal form for others", () => {
		const b = encodeRequest({ method: "GET", path: "/", fields: [{ name: "x-a", value: "b" }] }, 7);
		expect(toHex(b)).toBe(
			toHex(frame(1, 1, 7, cat(field(":method", "GET"), field(":path", "/"), field("x-a", "b")))),
		);
	});

	it("sends a body as DATA frames after a HEADERS frame without END", () => {
		const b = encodeRequest({ method: "GET", path: "/", body: "hello" }, 3);
		const fs = readFrames(b);
		expect(fs.map((f) => [f.type, f.flags, f.id])).toEqual([
			[1, 0, 3],
			[0, 1, 3],
		]);
		expect(text(fs[1]?.payload ?? new Uint8Array())).toBe("hello");
		expect(statuses(run(b))).toEqual([200]);
	});

	it("splits a large body at 65535 bytes", () => {
		const fs = readFrames(encodeRequest({ method: "GET", path: "/", body: new Uint8Array(70000) }));
		expect(fs.map((f) => [f.type, f.flags, f.payload.length])).toEqual([
			[1, 0, 10],
			[0, 0, 65535],
			[0, 1, 4465],
		]);
	});

	it("refuses input that cannot be encoded", () => {
		expect(() => encodeRequest({ method: "GET", path: "/", fields: [{ name: "", value: "x" }] })).toThrow(
			RangeError,
		);
		expect(() =>
			encodeRequest({ method: "GET", path: "/", fields: [{ name: "x".repeat(256), value: "x" }] }),
		).toThrow(RangeError);
		expect(() => encodeRequest({ method: "GET", path: "/".repeat(70000) })).toThrow(RangeError);
		expect(() => encodeRequest({ method: "GET", path: "/" }, -1)).toThrow(RangeError);
	});
});

// -------------------------------------------------------------- the cases of conformance.py

describe("bserve, as in tests/conformance.py", () => {
	const files = {
		"/index.html": "<h1>hi</h1>\n",
		"/empty.txt": "",
		"/sub/index.html": "sub\n",
	};
	const site = (bytes: Uint8Array) => run(bytes, files);

	it("GET returns 200, body, content-length, content-type", () => {
		const o = site(get("/index.html"));
		const r = o.replies[0] as Reply;
		expect(r.status).toBe(200);
		expect(text(r.body)).toBe("<h1>hi</h1>\n");
		expect(header(r, "content-length")).toBe("12");
		expect(header(r, "content-type")).toMatch(/^text\/html/);
		expect(header(r, "server")).toBe("bserve/1");
	});

	it("keeps the connection open: 5 requests, 1 connection", () => {
		const bytes = cat(...[1, 2, 3, 4, 5].map((id) => get(id % 2 ? "/index.html" : "/missing", id)));
		const o = site(bytes);
		expect(statuses(o)).toEqual([200, 404, 200, 404, 200]);
		expect(o.replies.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
		expect(o.closed).toBe(false);
	});

	it("answers pipelined requests in order", () => {
		const o = site(cat(get("/missing", 7), get("/index.html", 8)));
		expect(o.replies.map((r) => [r.id, r.status])).toEqual([
			[7, 404],
			[8, 200],
		]);
	});

	it("answers 404 for a missing file, with the short text body", () => {
		const r = site(get("/nope.html")).replies[0] as Reply;
		expect(r.status).toBe(404);
		expect(text(r.body)).toBe("404 Not Found\n");
		expect(header(r, "content-type")).toBe("text/plain; charset=utf-8");
	});

	it("answers 404 for traversal out of the root", () => {
		for (const p of [
			"/../outside/secret.txt",
			"/%2e%2e/%2e%2e/etc/passwd",
			"/..",
			"/../",
			"/docs/../../etc/passwd",
		]) {
			const r = site(get(p)).replies[0] as Reply;
			expect(r.status, p).toBe(404);
			expect(text(r.body)).not.toMatch(/secret/);
		}
	});

	it("maps a directory and a trailing slash to index.html, strips the query, decodes escapes", () => {
		const body = (p: string) => text((site(get(p)).replies[0] as Reply).body);
		expect(body("/")).toBe("<h1>hi</h1>\n");
		expect(body("/sub")).toBe("sub\n");
		expect(body("/sub/")).toBe("sub\n");
		expect(statuses(site(get("/index.html?x=1#frag")))).toEqual([200]);
		expect(statuses(site(get("/%69ndex.html")))).toEqual([200]);
	});

	it("sends a large file in several DATA frames, intact", () => {
		const big = Uint8Array.from({ length: 200_000 }, (_, i) => (i * 7 + (i >> 8)) & 255);
		const o = serve(get("/big.bin"), { "/big.bin": big }, { now: NOW });
		const frames = readFrames(o.raw);
		const data = frames.filter((f) => f.type === 0);
		expect(data.length).toBeGreaterThan(1);
		expect(data.every((f) => f.payload.length <= 65535)).toBe(true);
		expect(data.slice(0, -1).every((f) => !(f.flags & 1))).toBe(true);
		expect((data.at(-1) as { flags: number }).flags & 1).toBe(1);
		expect(data.map((f) => f.payload.length).slice(0, 3)).toEqual([16384, 16384, 16384]);
		const r = o.replies[0] as Reply;
		expect(header(r, "content-length")).toBe("200000");
		expect(header(r, "content-type")).toBe("application/octet-stream");
		expect(toHex(r.body)).toBe(toHex(big));
	});

	it("an empty file: HEADERS carries END, no DATA", () => {
		const o = site(get("/empty.txt"));
		const fs = readFrames(o.raw);
		expect(fs).toHaveLength(1);
		expect(fs[0]?.flags).toBe(1);
		expect(statuses(o)).toEqual([200]);
		expect(header(o.replies[0] as Reply, "content-length")).toBe("0");
		expect(header(o.replies[0] as Reply, "content-type")).toBe("text/plain; charset=utf-8");
	});

	it("HEAD: headers only, END on HEADERS, content-length of the file", () => {
		const o = site(get("/index.html", 1, "HEAD"));
		expect(readFrames(o.raw)).toHaveLength(1);
		expect(readFrames(o.raw)[0]?.flags).toBe(1);
		expect(header(o.replies[0] as Reply, "content-length")).toBe("12");
		expect(o.replies[0]?.body.length).toBe(0);
	});

	it("answers 405 for an unsupported method", () => {
		const r = site(get("/index.html", 1, "POST")).replies[0] as Reply;
		expect(r.status).toBe(405);
		expect(text(r.body)).toBe("405 Method Not Allowed\n");
	});

	const malformed: Record<string, Uint8Array> = {
		"truncated block": getBlock("/index.html").slice(0, -3),
		"unassigned index 0x0B": cat(getBlock("/index.html"), Uint8Array.of(0x0b, 0, 0)),
		"unassigned index 0xFF": cat(Uint8Array.of(0xff, 0, 0), getBlock("/index.html")),
		"empty literal name": cat(getBlock("/index.html"), Uint8Array.of(0, 0, 0, 0)),
		"upper-case literal name": cat(getBlock("/index.html"), field("X-Foo", "1")),
		"value length overruns": cat(getBlock("/index.html"), Uint8Array.of(6, 0xff, 0xff)),
		"missing :path": block(field(":method", "GET")),
		"missing :method": block(field(":path", "/index.html")),
		":path without leading /": block(field(":method", "GET"), field(":path", "index.html")),
		"duplicate :path": cat(getBlock("/index.html"), field(":path", "/x")),
		"bad percent escape": getBlock("/index%zz.html"),
		"percent-encoded NUL": getBlock("/index.html%00.txt"),
	};
	for (const [label, payload] of Object.entries(malformed)) {
		it(`answers 400 for ${label}, then still serves the next request`, () => {
			const o = site(cat(request(1, payload), get("/index.html", 2)));
			expect(statuses(o)).toEqual([400, 200]);
			expect(o.closed).toBe(false);
			expect(text(o.replies[0]?.body ?? new Uint8Array())).toBe("400 Bad Request\n");
		});
	}

	it("refuses very long paths with 400 or 404, never another file", () => {
		for (const n of [1000, 5000, 60000]) {
			const o = site(cat(get(`/${"a".repeat(n)}`, 1), get("/index.html", 9)));
			expect([400, 404]).toContain(o.replies[0]?.status);
			expect(o.replies[1]?.status).toBe(200);
		}
	});

	it("answers 400 for request number 0", () => {
		expect(statuses(site(get("/index.html", 0)))).toEqual([400]);
	});

	it("skips unknown frame types of any size without answering", () => {
		const junk = cat(
			frame(2, 0, 0),
			frame(0x7f, 0xff, 1, ascii("hello")),
			frame(0xff, 0, 9, new Uint8Array(65535).fill(1)),
		);
		const o = site(cat(junk, get("/index.html")));
		expect(statuses(o)).toEqual([200]);
		expect(readFrames(o.raw)[0]?.type).toBe(1);
		const alone = site(junk);
		expect(alone.raw.length).toBe(0);
		expect(alone.waiting).toBe(false);
		expect(alone.why).toMatch(/skipped/);
	});

	it("skips an unknown frame between a request's HEADERS and DATA", () => {
		const o = site(
			cat(
				request(1, getBlock("/index.html"), 0),
				frame(0x42, 0, 1, ascii("xx")),
				frame(0, 0, 1, ascii("ignored body")),
				frame(0, 1, 1),
			),
		);
		expect(statuses(o)).toEqual([200]);
		expect(o.waiting).toBe(false);
	});

	it("ignores unknown flag bits", () => {
		expect(statuses(site(request(1, getBlock("/index.html"), 0xfe | 1)))).toEqual([200]);
	});

	it("accepts the literal spelling of a table name", () => {
		const p = cat(field(":method", "GET", true), field(":path", "/index.html", true));
		expect(statuses(site(request(1, p)))).toEqual([200]);
	});

	it("ignores unknown literal fields", () => {
		const p = cat(getBlock("/index.html"), field("x-custom", Uint8Array.of(0, 0xff, 0x62)));
		expect(statuses(site(request(1, p)))).toEqual([200]);
	});

	it("answers 400 for DATA with no open request, and the answer carries that number", () => {
		const o = site(cat(frame(0, 1, 3, ascii("stray")), get("/index.html", 4)));
		expect(o.replies.map((r) => [r.id, r.status])).toEqual([
			[3, 400],
			[4, 200],
		]);
	});

	it("answers 400 for HEADERS while a body is open, and keeps the first request open", () => {
		const o = site(cat(request(1, getBlock("/index.html"), 0), get("/index.html", 2), frame(0, 1, 1)));
		expect(o.replies.map((r) => [r.id, r.status])).toEqual([
			[2, 400],
			[1, 200],
		]);
	});

	it("answers 400 for DATA of another number while a request is open", () => {
		const o = site(cat(request(1, getBlock("/index.html"), 0), frame(0, 1, 2), frame(0, 1, 1)));
		expect(o.replies.map((r) => [r.id, r.status])).toEqual([
			[2, 400],
			[1, 200],
		]);
	});
});

// ----------------------------------------------------------- behaviours found by comparison with the C server

describe("details of the C server that the port reproduces", () => {
	it("answers 400 (with a body) to a HEAD request that is malformed, but HEAD 404 has no body", () => {
		const bad = run(get("/%zz", 1, "HEAD")).replies[0] as Reply;
		expect(bad.status).toBe(400);
		expect(bad.body.length).toBe(16);
		const missing = run(get("/missing", 1, "HEAD")).replies[0] as Reply;
		expect(missing.status).toBe(404);
		expect(missing.body.length).toBe(0);
		expect(header(missing, "content-length")).toBe("14");
	});

	it("checks the path before the method: a bad path with a bad method is 400, not 405", () => {
		expect(statuses(run(get("/%zz", 1, "POST")))).toEqual([400]);
	});

	it("allows 64 fields and refuses 65", () => {
		const extra = (n: number) => Array.from({ length: n }, (_, i) => field(`x${i}`, "v"));
		const withFields = (n: number) =>
			request(1, cat(field(":method", "GET"), field(":path", "/"), ...extra(n - 2)));
		expect(statuses(run(withFields(64)))).toEqual([200]);
		expect(statuses(run(withFields(65)))).toEqual([400]);
	});

	it("limits the decoded path to 1023 bytes", () => {
		expect(statuses(run(get(`/${"a".repeat(1022)}`)))).toEqual([404]);
		expect(statuses(run(get(`/${"a".repeat(1023)}`)))).toEqual([400]);
		expect(statuses(run(get(`/${"%2f".repeat(1022)}`)))).toEqual([404]);
		expect(statuses(run(get(`/${"%2f".repeat(1023)}`)))).toEqual([400]);
	});

	it("a root named www can be re-entered through '..'", () => {
		expect(statuses(run(get("/../www/index.html")))).toEqual([200]);
		expect(statuses(run(get("/../other/index.html")))).toEqual([404]);
	});

	it("matches names without regard to case, as the macOS build does", () => {
		expect(statuses(run(get("/INDEX.HTML")))).toEqual([200]);
		expect(header(run(get("/DOCS/")).replies[0] as Reply, "content-type")).toBe("text/html; charset=utf-8");
		expect(statuses(run(get("/%C3%9F")))).toEqual([404]);
	});

	it("treats . and .. after a file by name only", () => {
		expect(statuses(run(get("/index.html/.")))).toEqual([200]);
		expect(statuses(run(get("/index.html/..")))).toEqual([200]);
		expect(statuses(run(get("/index.html/x")))).toEqual([404]);
		expect(statuses(run(get("/index.html/")))).toEqual([404]);
		expect(statuses(run(get("/nonexistent/../index.html")))).toEqual([404]);
	});

	it("serves the site's own files", () => {
		for (const path of Object.keys(SITE_FILES)) expect(statuses(run(get(path)))).toEqual([200]);
		expect(header(run(get("/style.css")).replies[0] as Reply, "content-type")).toBe("text/css");
	});
});

// ------------------------------------------------------------------------------- waiting and closing

describe("waiting and closing", () => {
	it("waits on an empty stream", () => {
		const o = run(new Uint8Array(0));
		expect([o.waiting, o.closed, o.raw.length]).toEqual([true, false, 0]);
		expect(o.why).toMatch(/waits/);
		expect(explain(new Uint8Array(0))).toEqual([]);
	});

	it("waits for the rest of a cut frame header", () => {
		const o = run(get("/").subarray(0, 5));
		expect([o.waiting, o.closed, o.raw.length]).toEqual([true, false, 0]);
		expect(o.why).toMatch(/cut off after 5 of 8/);
	});

	it("waits when the length says more than was sent, and answers nothing", () => {
		const o = run(get("/").subarray(0, 20));
		expect([o.waiting, o.closed, o.raw.length]).toEqual([true, false, 0]);
		expect(o.why).toMatch(/says \d+ bytes follow but only 12 arrived/);
	});

	it("waits for the body when HEADERS has no END", () => {
		const o = run(request(1, getBlock("/"), 0));
		expect([o.waiting, o.closed, o.raw.length]).toEqual([true, false, 0]);
		expect(o.why).toMatch(/body/);
	});

	it("answers what is complete and then waits for the cut frame", () => {
		const o = run(cat(get("/", 1), get("/missing", 2).subarray(0, 30)));
		expect(statuses(o)).toEqual([200]);
		expect(o.waiting).toBe(true);
	});

	it("does not wait after a complete request", () => {
		expect(run(get("/")).waiting).toBe(false);
	});

	it("closes when the client closes: a cut frame is dropped without an answer", () => {
		const cut = serve(get("/").subarray(0, 20), undefined, { now: NOW, clientCloses: true });
		expect([cut.closed, cut.waiting, cut.raw.length]).toEqual([true, false, 0]);
		const done = serve(cat(get("/", 1), get("/", 2).subarray(0, 9)), undefined, {
			now: NOW,
			clientCloses: true,
		});
		expect([done.closed, done.waiting, statuses(done)]).toEqual([true, false, [200]]);
	});
});

// ----------------------------------------------------------------------------------- explain

describe("explain", () => {
	it("flags an unassigned name code and everything after it", () => {
		const bytes = request(
			1,
			cat(field(":method", "GET"), Uint8Array.of(0x0b, 0, 1, 0x78), field(":path", "/")),
		);
		const parts = explain(bytes);
		expectCoverage(bytes, parts);
		const bad = parts.filter((p) => !p.ok);
		expect(bad.map((p) => p.name)).toEqual(["Field", "Rest of block"]);
		expect(bad[0]?.from).toBe(8 + 6);
		expect(bad[0]?.meaning).toMatch(/0x0b/);
		expect(bad[1]?.to).toBe(bytes.length);
	});

	it("flags the second :path, a path without /, a bad escape and an odd method", () => {
		const dup = explain(request(1, cat(getBlock("/a"), field(":path", "/b"))));
		expect(dup.filter((p) => !p.ok).map((p) => p.name)).toEqual(["Field"]);
		const noSlash = explain(request(1, block(field(":method", "GET"), field(":path", "index.html"))));
		expect(noSlash.filter((p) => !p.ok).map((p) => p.meaning)).toEqual(["the path must start with /"]);
		const esc = explain(request(1, getBlock("/a%zz")));
		expect(esc.filter((p) => !p.ok).map((p) => p.name)).toEqual(["Value"]);
		const post = explain(request(1, getBlock("/", "POST")));
		expect(post.filter((p) => !p.ok).map((p) => p.meaning)).toEqual(["only GET and HEAD are served here"]);
	});

	it("flags request number 0, an unknown frame type and refused frames", () => {
		const zero = explain(get("/", 0));
		expect(zero.find((p) => p.name === "Request number")?.ok).toBe(false);
		const unknown = explain(frame(0x42, 3, 5, ascii("abc")));
		expect(unknown.map((p) => [p.name, p.ok])).toEqual([
			["Length", true],
			["Type", false],
			["Flags", false],
			["Request number", false],
			["Skipped bytes", false],
		]);
		const stray = explain(frame(0, 1, 3, ascii("x")));
		expect(stray.find((p) => p.name === "Type")?.ok).toBe(false);
		expect(stray.find((p) => p.name === "Body")?.ok).toBe(false);
	});

	it("shows a cut frame: header and payload both", () => {
		const cutHeader = explain(get("/").subarray(0, 6));
		expect(cutHeader.every((p) => !p.ok)).toBe(true);
		expect(cutHeader.map((p) => p.name)).toEqual(["Length", "Type", "Flags", "Request number"]);
		const cutPayload = explain(get("/").subarray(0, 20));
		expect(cutPayload.at(-1)?.name).toBe("Payload");
		expect(cutPayload.at(-1)?.ok).toBe(false);
		expect(cutPayload.slice(0, 4).every((p) => p.ok)).toBe(true);
	});

	it("marks a HEADERS frame that lacks :method", () => {
		const parts = explain(request(1, field(":path", "/")));
		expect(parts.find((p) => p.name === "Type")?.ok).toBe(false);
		expect(parts.find((p) => p.name === "Type")?.meaning).toMatch(/no :method/);
	});

	it("covers every byte exactly once for 2000 random inputs, and never throws", () => {
		const rnd = prng(2026);
		const ri = (n: number) => Math.floor(rnd() * n);
		const pick = <T>(xs: readonly T[]) => xs[ri(xs.length)] as T;
		const pieces = [
			get("/"),
			get("/missing", 2),
			get("/docs", 3, "HEAD"),
			request(4, getBlock("/x"), 0),
			frame(0, 1, 4, ascii("body")),
			frame(0x42, 0, 1, ascii("zz")),
			request(5, cat(field(":method", "GET", true), field(":path", "/", true))),
		];
		for (let n = 0; n < 2000; n++) {
			let bytes: Uint8Array;
			const kind = ri(3);
			if (kind === 0) bytes = Uint8Array.from({ length: ri(120) }, () => ri(256));
			else {
				bytes = cat(...Array.from({ length: 1 + ri(3) }, () => pick(pieces)));
				const b = Uint8Array.from(bytes);
				for (let k = ri(4); k > 0 && b.length > 0; k--) b[ri(b.length)] = ri(256);
				bytes = kind === 1 ? b : b.subarray(0, ri(b.length + 1));
			}
			const parts = explain(bytes);
			expectCoverage(bytes, parts);
			const o = serve(bytes, undefined, { now: NOW });
			expect(answersOf(o.raw).map((r) => [r.id, r.status])).toEqual(o.replies.map((r) => [r.id, r.status]));
		}
	});

	it("never throws on awkward input", () => {
		for (const bytes of [
			new Uint8Array(0),
			new Uint8Array(1),
			new Uint8Array(7),
			new Uint8Array(8),
			new Uint8Array(100),
			new Uint8Array(70000).fill(255),
			new Uint8Array(70000).fill(1),
		]) {
			expectCoverage(bytes, explain(bytes));
			expect(() => serve(bytes)).not.toThrow();
		}
	});
});

// ---------------------------------------------------------------------------------- consistency

describe("outcome", () => {
	it("keeps replies in step with the raw bytes", () => {
		const o = run(cat(get("/index.html", 1), get("/docs", 2, "HEAD"), get("/nope", 3), get("/", 4, "POST")));
		expect(answersOf(o.raw)).toEqual(o.replies);
	});

	it("uses the clock for the date and plain words in the sentences", () => {
		const o = serve(get("/"), undefined, { now: new Date(Date.UTC(2027, 0, 2, 3, 4, 5)) });
		expect(header(o.replies[0] as Reply, "date")).toBe("Sat, 02 Jan 2027 03:04:05 GMT");
	});

	it("has no em-dash in any visible string", () => {
		const samples = [
			get("/"),
			get("/x"),
			get("/%zz"),
			get("/", 0),
			get("/", 1, "PUT"),
			frame(0, 1, 1),
			frame(1, 0, 1, new Uint8Array(0)),
			frame(9, 0, 1),
			get("/").subarray(0, 3),
			get("/").subarray(0, 30),
			cat(get("/"), get("/")),
			new Uint8Array(0),
			request(1, Uint8Array.of(0x0b)),
			request(1, Uint8Array.of(0, 0)),
			request(1, Uint8Array.of(0, 2, 0x41, 0x42)),
			request(1, Uint8Array.of(1, 0xff, 0xff)),
		];
		for (const s of samples) {
			const strings = [
				serve(s, undefined, { now: NOW }).why,
				serve(s, undefined, { now: NOW, clientCloses: true }).why,
				...explain(s).flatMap((p) => [p.name, p.meaning]),
			];
			for (const t of strings) {
				expect(t).not.toMatch(/\u2014|\u2013/);
			}
		}
	});
});
