// Differential test: the TypeScript port (serve) against the real C server (bserve).
//
//   BHTTP_REPO=/path/to/bhttp node --experimental-strip-types tools/bhttp-differential.ts [options]
//
// Options (all optional):
//   --repo DIR          the bhttp repository (default: $BHTTP_REPO); bserve is built with make if missing
//   --random N          random streams (noise, random frames, several requests in a row) on top of
//                       the systematic ones (default 4000)
//   --fin N             streams on connections the client closes after sending (default 2000)
//   --concurrency N     parallel connections (default 50)
//   --quiet-ms N        silence that means "the server has nothing more to say" (default 100)
//   --seed N            random seed (default 1)
//   --out FILE          write every difference, in full, to FILE as JSON
//
// Every stream goes over a fresh connection. The server's answer is compared byte for byte with
// serve(); the only thing that legitimately varies is the `date` header, whose value is masked on both
// sides (the real one is also checked for the expected format). Whether the server closed the
// connection is compared too. A difference is only reported after it is repeated twice with a much
// longer silence and fewer connections, so a busy machine cannot produce a false alarm.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { encodeRequest, SITE_FILES, serve } from "../src/bhttp/protocol.ts";

// ------------------------------------------------------------------------------------- options

function arg(name: string, fallback: string | undefined): string | undefined {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : fallback;
}
const REPO = arg("repo", process.env.BHTTP_REPO);
const RANDOM_COUNT = Number(arg("random", "4000"));
const FIN_COUNT = Number(arg("fin", "2000"));
const CONCURRENCY = Number(arg("concurrency", "50"));
const QUIET_MS = Number(arg("quiet-ms", "100"));
const SEED = Number(arg("seed", "1"));
const OUT = arg("out", undefined);
const CONFIRM_QUIET_MS = 2000;

if (!REPO) {
	console.error(
		"usage: BHTTP_REPO=/path/to/bhttp node --experimental-strip-types tools/bhttp-differential.ts",
	);
	process.exit(2);
}

// ----------------------------------------------------------------------------------- utilities

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const rng = mulberry32(SEED);
const rint = (n: number) => Math.floor(rng() * n);
const pick = <T>(xs: readonly T[]): T => xs[rint(xs.length)] as T;

const hex = (b: Uint8Array, max = 600) => {
	const s = Buffer.from(b.subarray(0, max)).toString("hex");
	return b.length > max ? `${s}... (${b.length} bytes)` : s;
};
const cat = (...xs: Uint8Array[]) => Buffer.concat(xs);

function frame(type: number, flags: number, id: number, payload: Uint8Array, lie = 0): Uint8Array {
	const len = (payload.length + lie) & 0xffff;
	const h = Buffer.alloc(8);
	h.writeUInt16BE(len, 0);
	h[2] = type;
	h[3] = flags;
	h.writeUInt32BE(id >>> 0, 4);
	return cat(h, payload);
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
function field(name: string, value: Uint8Array | string, literal = false): Uint8Array {
	const v = typeof value === "string" ? Buffer.from(value, "latin1") : value;
	const idx = STATIC.indexOf(name);
	const head =
		idx > 0 && !literal
			? Buffer.from([idx])
			: cat(Buffer.from([0, name.length]), Buffer.from(name, "latin1"));
	return cat(head, Buffer.from([v.length >> 8, v.length & 255]), v);
}

// ------------------------------------------------------------------------------ the test cases

type Case = { label: string; bytes: Uint8Array };

const HOSTY = [
	{ name: "host", value: "localhost:9000" },
	{ name: "user-agent", value: "bcurl/1" },
	{ name: "accept", value: "*/*" },
];
const get = (p: string, method = "GET", id = 1) => encodeRequest({ method, path: p, fields: HOSTY }, id);

const bases: [string, Uint8Array][] = [
	["spec", get("/index.html")],
	["head", get("/about.html", "HEAD", 2)],
	["dir", encodeRequest({ method: "GET", path: "/docs/", fields: [{ name: "x-test", value: "yes" }] }, 3)],
	["404", get("/missing.txt", "GET", 4)],
	["405", get("/index.html", "POST", 5)],
	["body", encodeRequest({ method: "GET", path: "/style.css", fields: HOSTY, body: "hello" }, 6)],
	["pipe", cat(get("/index.html"), get("/docs", "HEAD", 2))],
	["skip", cat(frame(0x42, 0xff, 7, Buffer.from("grease")), get("/style.css", "GET", 8))],
	["pct", get("/%69ndex.html?x=1#f", "GET", 9)],
	[
		"literal",
		frame(
			1,
			1,
			10,
			cat(field(":method", "GET", true), field(":path", "/about.html", true), field("x-long-name", "v")),
		),
	],
	["stray", cat(frame(0, 1, 3, Buffer.from("stray")), get("/index.html", "GET", 4))],
	[
		"busy",
		cat(
			frame(1, 0, 1, cat(field(":method", "GET"), field(":path", "/index.html"))),
			get("/about.html", "GET", 2),
			frame(0, 0, 1, Buffer.from("ab")),
			frame(0, 1, 1, Buffer.alloc(0)),
		),
	],
];

const INTERESTING = [0x00, 0x01, 0x02, 0x0a, 0x0b, 0x20, 0x25, 0x2e, 0x2f, 0x3f, 0x41, 0x7f, 0x80, 0xff];

function mutateSubstitute(): Case[] {
	const cases: Case[] = [];
	for (const [name, base] of bases) {
		for (let pos = 0; pos < base.length; pos++) {
			// The spec example gets every other value at every position; the rest get a rotating handful.
			const values = new Set<number>();
			if (name === "spec") for (let v = 0; v < 256; v++) values.add(v);
			else {
				for (let k = 0; k < 5; k++) values.add(INTERESTING[(pos * 3 + k * 5) % INTERESTING.length] as number);
				values.add(rint(256));
			}
			for (const v of values) {
				if (v === base[pos]) continue;
				const b = Buffer.from(base);
				b[pos] = v;
				cases.push({ label: `${name}: byte ${pos} -> ${v}`, bytes: b });
			}
		}
	}
	return cases;
}

function mutateDeleteInsertTruncate(): Case[] {
	const cases: Case[] = [];
	for (const [name, base] of bases) {
		for (let pos = 0; pos <= base.length; pos++) {
			cases.push({ label: `${name}: first ${pos} bytes`, bytes: base.subarray(0, pos) });
			if (pos < base.length) {
				cases.push({
					label: `${name}: delete byte ${pos}`,
					bytes: cat(base.subarray(0, pos), base.subarray(pos + 1)),
				});
				const n = 2 + rint(4);
				cases.push({
					label: `${name}: delete ${n} at ${pos}`,
					bytes: cat(base.subarray(0, pos), base.subarray(pos + n)),
				});
			}
			for (let k = 0; k < 3; k++) {
				const v = rng() < 0.5 ? pick(INTERESTING) : rint(256);
				cases.push({
					label: `${name}: insert ${v} at ${pos}`,
					bytes: cat(base.subarray(0, pos), Buffer.from([v]), base.subarray(pos)),
				});
			}
		}
	}
	return cases;
}

function mutateOne(b: Uint8Array): Uint8Array {
	const buf = Buffer.from(b);
	if (buf.length === 0) return buf;
	const n = rng() < 0.7 ? 1 : 1 + rint(3);
	for (let k = 0; k < n; k++) {
		const pos = rint(buf.length);
		const r = rng();
		if (r < 0.7) buf[pos] = rng() < 0.5 ? pick(INTERESTING) : rint(256);
		else if (r < 0.85) return cat(buf.subarray(0, pos), buf.subarray(pos + 1 + rint(3)));
		else return cat(buf.subarray(0, pos), Buffer.from([rint(256)]), buf.subarray(pos));
	}
	return buf;
}

function multi(): Case {
	const n = 2 + rint(3);
	const parts: Uint8Array[] = [];
	const names: string[] = [];
	for (let i = 0; i < n; i++) {
		const [name, base] = pick(bases);
		const m = rng() < 0.5 ? mutateOne(base) : base;
		parts.push(m);
		names.push(name);
	}
	let all = cat(...parts);
	if (rng() < 0.25) all = all.subarray(0, rint(all.length + 1));
	return { label: `multi: ${names.join("+")}`, bytes: all };
}

const PATHS = [
	"/",
	"/index.html",
	"/about.html",
	"/style.css",
	"/docs",
	"/docs/",
	"/docs/index.html",
	"/nope",
	"/%2e%2e/",
	"/..",
	"/x?y",
	"/#z",
	"/%41",
	"/%",
	"/%0",
	"/%zz",
	"/%00",
	"index.html",
	"",
	"/a b",
	"/\xff",
];
const METHODS = ["GET", "HEAD", "POST", "get", "", "DELETE", "GET ", "HEA"];

function randBlock(): Uint8Array {
	const parts: Uint8Array[] = [];
	const n = rint(6);
	for (let i = 0; i < n; i++) {
		const r = rng();
		if (r < 0.28) parts.push(field(":method", pick(METHODS), rng() < 0.2));
		else if (r < 0.56) parts.push(field(":path", pick(PATHS), rng() < 0.2));
		else if (r < 0.7) parts.push(field(pick(STATIC.slice(4)), "v"));
		else if (r < 0.82) {
			const nm = Buffer.from(
				Array.from({ length: 1 + rint(6) }, () => (rng() < 0.9 ? 97 + rint(26) : rint(256))),
			);
			parts.push(cat(Buffer.from([0, nm.length]), nm, Buffer.from([0, 1]), Buffer.from("v")));
		} else if (r < 0.9) parts.push(Buffer.from([rint(14), rint(2), rint(4)]));
		else parts.push(Buffer.from(Array.from({ length: rint(8) }, () => rint(256))));
	}
	return cat(...parts);
}

function randFrame(): Uint8Array {
	const type = pick([1, 1, 1, 1, 0, 0, 0, 2, 0x42, 0xff, rint(256)]);
	const flags = pick([0, 1, 1, 1, 0xfe, 0xff, rint(256)]);
	const id = pick([1, 1, 1, 2, 3, 0, 0xffffffff, rint(2 ** 32)]);
	const payload =
		type === 1 && rng() < 0.9 ? randBlock() : Buffer.from(Array.from({ length: rint(30) }, () => rint(256)));
	const lie = rng() < 0.1 ? pick([-2, -1, 1, 2, 100]) : 0;
	return frame(type, flags, id, payload, lie);
}

function randomStructured(): Case {
	const n = 1 + rint(4);
	let all = cat(...Array.from({ length: n }, randFrame));
	if (rng() < 0.15) all = all.subarray(0, rint(all.length + 1));
	if (rng() < 0.1) all = cat(all, Buffer.from(Array.from({ length: rint(10) }, () => rint(256))));
	return { label: `structured x${n}`, bytes: all };
}

function noise(): Case {
	return {
		label: "noise",
		bytes: Buffer.from(Array.from({ length: rint(rng() < 0.9 ? 80 : 400) }, () => rint(256))),
	};
}

function special(rootLen: number): Case[] {
	const cases: Case[] = [];
	const req = (label: string, p: string, method = "GET") => cases.push({ label, bytes: get(p, method) });
	const paths = [
		"/INDEX.HTML",
		"/Docs/Index.HTML",
		"/DOCS",
		"/docs//",
		"//docs",
		"/.",
		"/./",
		"/..",
		"/../",
		"/../www/index.html",
		"/../WWW/INDEX.html",
		"/docs/..",
		"/docs/../",
		"/docs/../index.html",
		"/docs/../docs/../index.html",
		"/index.html/",
		"/index.html/.",
		"/index.html/..",
		"/index.html/../index.html",
		"/index.html/x",
		"/index.html//",
		"/nonexist/../index.html",
		"/nonexist/..",
		"/docs/nonexist/..",
		"/%C5%BFtyle.css",
		"/%C4%B1ndex.html",
		"/%C4%B0ndex.html",
		"/style.c%C3%9F",
		"/style.%43SS",
		"/%EF%AC%86yle.css",
		"/%EF%AC%85yle.css",
		"/style.c%E1%BA%9E",
		"/%E2%84%AAx",
		"/inde%CC%81x.html",
		"/\xc5\xbftyle.css",
		"/%2e%2e/%2e%2e/etc/passwd",
		"/%2E%2E/www/index.html",
		"/index.html?",
		"/index.html#",
		"/?",
		"/#",
		"/docs?x#y",
		"/%2findex.html",
		"//index.html",
		"/index%2ehtml",
		"/index.html%00",
		"/%00",
		"/%0",
		"/%g0",
		"/%",
		"/a%",
		"/index.html%",
		"/index.html%4",
		"/\u00e9",
		"/\u017ftyle.css",
		"/style.css\u0000",
		"/a/../../../../../../etc/passwd",
		"/docs/../../www/docs/index.html",
		"/docs/../../../..",
	];
	for (const p of paths) req(`special path ${JSON.stringify(p)}`, p);
	for (const m of ["HEAD", "POST", "PUT", "get", "", "GET\u0000", "HEAD "])
		req(`special method ${JSON.stringify(m)}`, "/index.html", m);
	for (const m of ["HEAD", "POST"])
		for (const p of ["/missing", "/%zz", "/", "/docs"]) req(`special ${m} ${p}`, p, m);
	// Paths near the length limits: padding with "./" so the file still exists once resolved.
	for (let total = 1005; total <= 1030; total++) {
		const pad = total - rootLen - 11;
		if (pad < 1) continue;
		const p = `/${"./".repeat(Math.floor(pad / 2))}${pad % 2 ? "/" : ""}index.html`;
		req(`special path padded so that root+path is about ${total}`, p);
	}
	for (let n = 1015; n <= 1030; n++) {
		req(`special plain path of ${n} bytes`, `/${"a".repeat(n - 1)}`);
		req(`special dotted path of ${n} bytes`, `/${"/".repeat(n - 11)}index.html`.slice(0, n));
	}
	for (const n of [1020, 1022, 1023, 1024, 1025])
		req(`special escaped path decoding to ${n} bytes`, `/${"%2f".repeat(n - 1)}`);
	for (const n of [2000, 5000, 30000, 60000]) req(`special path of ${n} bytes`, `/${"a".repeat(n)}`);
	// Field counts and long values.
	for (const n of [62, 63, 64, 65, 66, 200]) {
		const pairs = Array.from({ length: n - 2 }, (_, i) => field(`x${i}`, "v"));
		cases.push({
			label: `special block with ${n} fields`,
			bytes: frame(1, 1, 1, cat(field(":method", "GET"), field(":path", "/"), ...pairs)),
		});
		cases.push({
			label: `special block with ${n} fields, pseudo-headers last`,
			bytes: frame(1, 1, 1, cat(...pairs, field(":method", "GET"), field(":path", "/"))),
		});
	}
	cases.push({
		label: "special 65535-byte header block",
		bytes: frame(
			1,
			1,
			1,
			cat(field(":method", "GET"), field(":path", "/"), field("x-big", Buffer.alloc(65535 - 25, 0x61))),
		),
	});
	cases.push({
		label: "special 65535-byte value",
		bytes: frame(
			1,
			1,
			1,
			cat(
				field(":method", "GET"),
				field(":path", "/x"),
				Buffer.from([0, 1, 0x78, 0xff, 0xff]),
				Buffer.alloc(20),
			),
		),
	});
	cases.push({
		label: "special body of 65535 bytes",
		bytes: cat(
			frame(1, 0, 1, cat(field(":method", "GET"), field(":path", "/"))),
			frame(0, 0, 1, Buffer.alloc(65535, 7)),
			frame(0, 1, 1, Buffer.alloc(0)),
		),
	});
	// Frame types, flags and request numbers.
	for (const t of [2, 3, 0x7f, 0x80, 0xbb, 0xff]) {
		for (const len of [0, 1, 100, 65535])
			cases.push({
				label: `special unknown type ${t} len ${len}`,
				bytes: cat(frame(t, 0xff, 0, Buffer.alloc(len, 9)), get("/")),
			});
	}
	for (const id of [0, 1, 2, 255, 256, 65536, 0x7fffffff, 0x80000000, 0xffffffff]) {
		cases.push({ label: `special request number ${id}`, bytes: get("/", "GET", id) });
		cases.push({ label: `special data number ${id}`, bytes: frame(0, 1, id, Buffer.from("x")) });
	}
	for (let fl = 0; fl < 256; fl += 1)
		cases.push({
			label: `special flags ${fl}`,
			bytes: cat(
				frame(1, fl, 1, cat(field(":method", "GET"), field(":path", "/index.html"))),
				frame(0, 1, 1, Buffer.from("body")),
			),
		});
	cases.push({ label: "special empty stream", bytes: Buffer.alloc(0) });
	for (let n = 1; n < 8; n++) cases.push({ label: `special ${n} zero bytes`, bytes: Buffer.alloc(n) });
	cases.push({ label: "special 8 zero bytes", bytes: Buffer.alloc(8) });
	cases.push({
		label: "special 1000 requests in a row",
		bytes: cat(...Array.from({ length: 100 }, (_, i) => get(i % 3 ? "/index.html" : "/nope", "GET", i + 1))),
	});
	return cases;
}

function buildCases(rootLen: number, randomCount: number): Case[] {
	const all: Case[] = [...special(rootLen), ...mutateSubstitute(), ...mutateDeleteInsertTruncate()];
	const randoms: (() => Case)[] = [multi, randomStructured, randomStructured, noise];
	for (let i = 0; i < randomCount; i++) all.push(pick(randoms)());
	return all;
}

// ------------------------------------------------------------------------------ talking to bserve

type Observed = { raw: Buffer; closed: boolean; note: string };

function exchange(port: number, bytes: Uint8Array, mode: "open" | "fin", quietMs: number): Promise<Observed> {
	return new Promise((resolve) => {
		const s = net.connect({ port, host: "127.0.0.1" });
		const chunks: Buffer[] = [];
		let closed = false;
		let note = "";
		let done = false;
		let timer: NodeJS.Timeout | undefined;
		const finish = () => {
			if (done) return;
			done = true;
			if (timer) clearTimeout(timer);
			s.resetAndDestroy();
			resolve({ raw: Buffer.concat(chunks), closed, note });
		};
		const arm = (ms: number) => {
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				if (mode === "fin") note = "no close after FIN";
				finish();
			}, ms);
		};
		s.on("data", (c) => {
			chunks.push(Buffer.from(c));
			arm(mode === "open" ? quietMs : 5000);
		});
		s.on("end", () => {
			closed = true;
			finish();
		});
		s.on("close", () => {
			closed = true;
			finish();
		});
		s.on("error", (e: NodeJS.ErrnoException) => {
			closed = true;
			note = `socket error ${e.code}`;
			finish();
		});
		s.on("connect", () => {
			s.write(bytes, () => {
				if (mode === "fin") s.end();
				arm(mode === "open" ? quietMs : 5000);
			});
		});
	});
}

async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
	const out = new Array<R>(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: n }, async () => {
			for (;;) {
				const i = next++;
				if (i >= items.length) return;
				out[i] = await fn(items[i] as T, i);
			}
		}),
	);
	return out;
}

// ---------------------------------------------------------------------------------- comparison

const DATE_RE =
	/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d\d (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d\d:\d\d:\d\d GMT$/;

/** Overwrites the value of every `date` field in the response frames and reports whether all had the expected shape. */
function maskDates(raw: Uint8Array): { masked: Buffer; badDates: number } {
	const out = Buffer.from(raw);
	let bad = 0;
	let pos = 0;
	while (pos + 8 <= out.length) {
		const len = out.readUInt16BE(pos);
		if (pos + 8 + len > out.length) break;
		if (out[pos + 2] === 1) {
			let i = pos + 8;
			const end = pos + 8 + len;
			while (i < end) {
				const pre = out[i++] as number;
				if (pre === 0) i += 1 + (out[i] as number);
				if (i + 2 > end) break;
				const vl = out.readUInt16BE(i);
				i += 2;
				if (pre === 10) {
					if (!DATE_RE.test(out.toString("latin1", i, i + vl))) bad++;
					out.fill(0x30, i, i + vl);
				}
				i += vl;
			}
		}
		pos += 8 + len;
	}
	return { masked: out, badDates: bad };
}

type Difference = {
	label: string;
	mode: string;
	input: string;
	expected: string;
	actual: string;
	expectedClosed: boolean;
	actualClosed: boolean;
	why: string;
	note: string;
};

function compare(
	c: Case,
	obs: Observed,
	mode: "open" | "fin",
	root: string,
): { diff: Difference | null; badDates: number } {
	const model = serve(c.bytes, SITE_FILES, { root, clientCloses: mode === "fin" });
	const want = maskDates(model.raw).masked;
	const got = maskDates(obs.raw);
	const same = want.equals(got.masked) && model.closed === obs.closed;
	return {
		badDates: got.badDates,
		diff: same
			? null
			: {
					label: c.label,
					mode,
					input: hex(c.bytes),
					expected: hex(model.raw),
					actual: hex(obs.raw),
					expectedClosed: model.closed,
					actualClosed: obs.closed,
					why: model.why,
					note: obs.note,
				},
	};
}

// ---------------------------------------------------------------------------------------- main

async function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const port = (srv.address() as net.AddressInfo).port;
			srv.close(() => resolve(port));
		});
	});
}

async function waitListening(port: number): Promise<void> {
	for (let i = 0; i < 100; i++) {
		const ok = await new Promise<boolean>((res) => {
			const s = net.connect({ port, host: "127.0.0.1" });
			s.on("connect", () => {
				s.destroy();
				res(true);
			});
			s.on("error", () => res(false));
		});
		if (ok) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error("bserve did not start");
}

async function main() {
	const repo = path.resolve(REPO as string);
	const exe = path.join(repo, "bserve");
	if (!fs.existsSync(exe)) execFileSync("make", ["-C", repo, "bserve"], { stdio: "inherit" });

	// The site root sits alone in a fresh folder, so that nothing next to it can be reached through "..".
	const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bhttp-diff-")));
	fs.cpSync(path.join(repo, "www"), path.join(tmp, "www"), { recursive: true });
	const root = fs.realpathSync(path.join(tmp, "www"));
	for (const [name, content] of Object.entries(SITE_FILES)) {
		const onDisk = fs.readFileSync(path.join(root, name));
		if (!onDisk.equals(Buffer.from(content, "latin1")))
			throw new Error(`embedded ${name} differs from the repository's www/`);
	}

	const port = await freePort();
	const server: ChildProcess = spawn(exe, [root, String(port)], { stdio: "ignore" });
	let serverDied = false;
	server.on("exit", () => {
		serverDied = true;
	});
	const cleanup = () => {
		if (!serverDied) server.kill("SIGTERM");
		fs.rmSync(tmp, { recursive: true, force: true });
	};
	process.on("SIGINT", () => {
		cleanup();
		process.exit(130);
	});

	try {
		await waitListening(port);
		const cases = buildCases(root.length, RANDOM_COUNT);
		const fin = Array.from({ length: FIN_COUNT }, () => pick(cases));
		console.log(`bserve on port ${port}, root ${root} (${root.length} bytes)`);
		console.log(
			`${cases.length} streams on open connections, ${fin.length} on connections the client closes`,
		);

		const t0 = Date.now();
		const diffs: Difference[] = [];
		let candidates = 0;
		let badDates = 0;
		let done = 0;
		const kinds = new Map<string, number>();
		const suspects: { c: Case; mode: "open" | "fin" }[] = [];

		const check = async (c: Case, mode: "open" | "fin") => {
			const obs = await exchange(port, c.bytes, mode, QUIET_MS);
			const r = compare(c, obs, mode, root);
			badDates += r.badDates;
			if (r.diff) suspects.push({ c, mode });
			const kind = c.label.split(/[: ]/)[0] as string;
			kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
			if (++done % 4000 === 0) console.log(`  ${done} done, ${suspects.length} to look at again`);
			if (serverDied) throw new Error("bserve itself died");
		};
		await pool(cases, CONCURRENCY, (c) => check(c, "open"));
		await pool(fin, CONCURRENCY, (c) => check(c, "fin"));

		// Anything that differed under load is repeated with fewer connections and a longer silence,
		// then once more one at a time, before it counts as a difference.
		candidates = suspects.length;
		const second = (
			await pool(suspects, 8, async (x) => {
				const r = compare(x.c, await exchange(port, x.c.bytes, x.mode, 500), x.mode, root);
				return r.diff ? x : null;
			})
		).filter((x) => x !== null);
		for (const x of second) {
			const r = compare(x.c, await exchange(port, x.c.bytes, x.mode, CONFIRM_QUIET_MS), x.mode, root);
			if (r.diff) diffs.push(r.diff);
		}

		// A longer silence on a sample must not reveal answers that came after the short one.
		const sample = Array.from({ length: 200 }, () => pick(cases));
		let late = 0;
		await pool(sample, CONCURRENCY, async (c) => {
			const a = await exchange(port, c.bytes, "open", 1000);
			const r = compare(c, a, "open", root);
			if (r.diff) late++;
		});

		const seconds = (Date.now() - t0) / 1000;
		for (const d of diffs.slice(0, 10)) {
			console.log(`\nDIFFERENCE (${d.mode}): ${d.label}`);
			console.log(`  input    ${d.input}`);
			console.log(`  expected ${d.expected}  closed=${d.expectedClosed}`);
			console.log(`  actual   ${d.actual}  closed=${d.actualClosed} ${d.note}`);
			console.log(`  model    ${d.why}`);
		}
		if (OUT) fs.writeFileSync(OUT, JSON.stringify(diffs, null, 1));
		const total = cases.length + fin.length;
		console.log(`\nby kind: ${[...kinds].map(([k, n]) => `${k} ${n}`).join(", ")}`);
		console.log(
			`dates in the wrong format: ${badDates}; repeated under lighter load: ${candidates}; long-silence sample disagreements: ${late}`,
		);
		console.log(`streams: ${total}, differences: ${diffs.length}, seconds: ${seconds.toFixed(1)}`);
		process.exitCode = diffs.length === 0 && badDates === 0 && late === 0 ? 0 : 1;
	} finally {
		cleanup();
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
